import { isDeepStrictEqual as same } from 'node:util'
import { digest } from '../generate/project.js'
import { VERSION } from '../version.js'
import { desktopApproval } from './desktop.js'
import { bindResultDocument, dispose } from './desktop-chain.js'
import { traceSha256 } from './desktop-example.js'
import { fieldProbes } from './desktop-field-results.js'
import { ensureDesktop as check } from './desktop-host.js'
import { inputSha256, plannedName } from './desktop-params.js'
import { resultProbes } from './desktop-result-probes.js'
import { approvedDocument, readDesktop, type PairRefs } from './desktop-state-discovery.js'
import { verifyDocumentSource } from './desktop-state-plan.js'
import { documentView, stateStamp } from './desktop-state.js'
import { hash, taskString, type ChainSource } from './local.js'
import { desktopMode, seal, type Manifest } from './manifest.js'
import type { LiveApp } from './types.js'

// Derive one independently approvable route per verified producer. No launch,
// model, GUI action or new example is needed to enumerate these choices.
export async function resultChoices(refs: PairRefs, first: Manifest, second: Manifest) {
  const a = first.source,
    b = second.source
  check(
    a.type === 'desktop' &&
      b.type === 'desktop' &&
      first.edit &&
      !first.visible &&
      !first.explore &&
      !first.storeId &&
      a.trials &&
      a.approval &&
      a.approval === first.identity.approval &&
      a.approval === desktopApproval(a, first.identity) &&
      !a.controls.length &&
      a.selected?.length &&
      first.actions[0]?.name === 'desktop_read' &&
      !first.actions[0].mutates &&
      first.actions.slice(1).every((t) => t.mutates) &&
      refs.first.directory !== refs.second.directory &&
      refs.first.pin !== refs.second.pin &&
      refs.first.pin === seal(first) &&
      refs.second.pin === seal(second),
    'COMPOSE_SOURCE',
  )
  check(a.image === refs.image && b.image === (refs.withImage ?? refs.image), 'IMAGE_GRANT')
  const document = approvedDocument(second)
  verifyDocumentSource(second, document)
  const probes =
    a.suggestions || a.formResult || a.discoverEffects
      ? await fieldProbes(first)
      : await resultProbes(first)
  check(
    probes.length > 0 &&
      same(
        probes.map((p) => p.tool),
        first.actions.slice(1).map((t) => t.name),
      ) &&
      new Set(probes.map((p) => p.tool)).size === probes.length,
    'COMPOSE_SOURCE',
  )
  const choices = probes.map(({ mode, tool, samples }, i) => {
    const action = first.actions[i + 1]!
    const name = plannedName(tool, document)
    check(
      mode === desktopMode(a) &&
        name !== tool &&
        name !== document &&
        samples.length === 2 &&
        samples.every(
          (s) =>
            digest.safeParse(s.outputSha256).success &&
            s.outputSha256 !== hash('') &&
            Object.values(s.input).every((value) => taskString.safeParse(value).success),
        ) &&
        inputSha256(samples[0].input) !== inputSha256(samples[1].input) &&
        samples[0].outputSha256 !== samples[1].outputSha256,
      'COMPOSE_SOURCE',
    )
    const preview = {
      plan: { mode, first: tool, second: document, name },
      pins: [refs.first.pin, refs.second.pin],
      applications: [a.file, b.file],
      description: action.description,
      inputSchema: action.inputSchema,
      binding: {
        from: 'first.text',
        to: 'second.' + document + '.value',
        verification: 'both-windows+resource',
      },
      samples,
    }
    const approval = hash(
      JSON.stringify([
        VERSION,
        'discover-result',
        refs.first.directory,
        refs.second.directory,
        refs.image,
        refs.withImage,
        preview,
      ]),
    )
    return { ...preview, approval }
  })
  check(new Set(choices.map((c) => c.plan.name)).size === choices.length, 'COMPOSE_SOURCE')
  return choices
}
type Choice = Awaited<ReturnType<typeof resultChoices>>[number]

function witnessDigest(
  approval: string,
  blank: string,
  input: string,
  output: string,
  trace: string,
) {
  return hash(JSON.stringify([approval, blank, input, output, trace]))
}

export async function verifyResultDiscovery(s: ChainSource, first: Manifest, second: Manifest) {
  const { document, ...plan } = s.plan
  const choice = (await resultChoices(s, first, second)).find(
    (c) => c.approval === document?.approval,
  )
  check(document && choice && same(plan, choice.plan), 'COMPOSE_PROOF')
  for (const [i, w] of [s.demo, s.check].entries()) {
    const sample = choice.samples[i]!
    check(
      w.inputSha256 === inputSha256(sample.input) &&
        w.outputSha256 === sample.outputSha256 &&
        w.handoffSha256 === sample.outputSha256 &&
        w.digest ===
          witnessDigest(
            choice.approval,
            document.blank,
            w.inputSha256,
            w.outputSha256,
            w.traceSha256,
          ),
      'COMPOSE_PROOF',
    )
  }
}

// A result known only by digest is never reconstructed. Derive the actual
// bytes from the producer and check them before writing anything to the editor.
export async function tryResults(
  choice: Choice,
  open: () => Promise<{ first: LiveApp; second: LiveApp }>,
) {
  const { plan, approval, pins } = choice
  async function trial(index: number, prior?: string) {
    const apps = await open()
    try {
      const blank = stateStamp(documentView.parse(await readDesktop(apps.second)))
      check(!prior || blank === prior, 'COMPOSE_PROOF')
      const { first, second } = bindResultDocument(
        apps.first,
        apps.second,
        plan.mode,
        plan.first,
        plan.second,
        blank,
      )
      await first.blank()
      await second.blank()
      const { input, outputSha256 } = choice.samples[index]!
      const left = await first.run(input)
      check(
        hash(left.text) === outputSha256 && taskString.safeParse(left.text).success,
        'COMPOSE_REPLAY',
      )
      const right = await second.run({ value: left.text })
      check(
        right.text === left.text &&
          (await first.verify()).stamp === left.stamp &&
          (await second.verify()).stamp === right.stamp,
        'COMPOSE_REPLAY',
      )
      const trace = traceSha256(left.output, right.output)
      const example = {
        mode: plan.mode,
        first: plan.first,
        second: plan.second,
        pin: pins[0]!,
        withPin: pins[1]!,
        input,
        handoff: left.text,
        output: right.text,
        traceSha256: trace,
        digest: witnessDigest(approval, blank, inputSha256(input), outputSha256, trace),
      }
      return { blank, example }
    } finally {
      await dispose(apps)
    }
  }
  const a = await trial(0)
  const b = await trial(1, a.blank)
  return { document: { approval, blank: a.blank }, trials: [a.example, b.example] as const }
}
