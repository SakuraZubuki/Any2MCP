import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { VERSION } from '../version.js'
import { digest } from '../generate/project.js'
import { desktopApproval, desktopInputSchema, inspect } from './desktop.js'
import { documentProof, documentTrial } from './desktop-document.js'
import { isBlankEditor } from './desktop-editor-suggest.js'
import { ensureDesktop as check } from './desktop-host.js'
import { windowCandidate } from './desktop-suggestions.js'
import { traceSha256 } from './desktop-example.js'
import { inputSha256, plannedName } from './desktop-params.js'
import { dispose } from './desktop-chain.js'
import { bindState } from './desktop-state-chain.js'
import { stateProbes } from './desktop-state-probes.js'
import { stateParameters, verifyStateSources } from './desktop-state-plan.js'
import {
  stateStamp,
  stateView,
  documentView,
  changeState,
  projectState,
  type StatePlan,
} from './desktop-state.js'
import { hash, statePlan, type ChainSource } from './local.js'
import { seal, type Manifest } from './manifest.js'
import type { LiveApp } from './types.js'
import type { SettingsProposal } from './desktop-settings.js'

export type PairRefs = Pick<ChainSource, 'first' | 'second' | 'image' | 'withImage'>
type Projection = NonNullable<StatePlan['discovery']>['projection']

// No recordings, process launches or guessed tool names. Only accept a
// previously exercised document. Any auxiliary fields need a pinned proof.
export function approvedDocument(m: Manifest) {
  const { source, identity, actions } = m
  const parsed = z
    .object({
      initial: digest,
      bridgeDigest: digest,
      candidates: z.array(windowCandidate).min(1).max(13),
      trials: z.tuple([documentTrial]),
    })
    .safeParse(identity)
  check(
    parsed.success &&
      source.type === 'desktop' &&
      !m.explore &&
      m.edit &&
      !source.controls.length &&
      source.approval === desktopApproval(source, identity) &&
      identity.menus === undefined,
    'COMPOSE_SOURCE',
  )
  const { candidates } = parsed.data
  const candidate = candidates.find((c) => c.control.kind === 'multiline')
  check(candidate, 'COMPOSE_SOURCE')
  const controls = candidates.map((c) => ({ ...c.control, disabled: false, value: '' }))
  const field = controls[candidates.indexOf(candidate)]!
  const view = { title: '', controls, lines: [] }
  const guard = source.guardDocument
    ? documentProof(identity, candidate.name).documentEvidence.guard
    : undefined
  check(
    (guard || isBlankEditor(field)) &&
      same(inspect(view), parsed.data.candidates) &&
      actions[0]?.name === 'desktop_read' &&
      actions[1]?.name === candidate.name &&
      same(
        actions[1].inputSchema,
        z.toJSONSchema(z.strictObject(desktopInputSchema(field, guard)), { io: 'input' }),
      ),
    'COMPOSE_SOURCE',
  )
  return candidate.name
}

export function discoveryPlan(refs: PairRefs, first: Manifest, second: Manifest) {
  const a = first.source,
    b = second.source
  check(
    a.type === 'desktop' &&
      b.type === 'desktop' &&
      refs.first.directory !== refs.second.directory &&
      refs.first.pin !== refs.second.pin &&
      refs.first.pin === seal(first) &&
      refs.second.pin === seal(second),
    'COMPOSE_SOURCE',
  )
  check(a.image === refs.image && b.image === (refs.withImage ?? refs.image), 'IMAGE_GRANT')
  const document = approvedDocument(second)
  const { tools, samples } = stateProbes(first)
  const fields = stateParameters(tools)
  const projection: Projection = a.settingsApproval ? 'labels' : 'text'
  const properties = verifyStateSources(
    { fields, discovery: { projection } },
    first,
    second,
    document,
  )
  const plan = {
    mode: 'state' as const,
    name: plannedName(tools[0]!, document, { fields }),
    first: tools[0]!,
    second: document,
    state: { fields, projection },
  }
  // stateProbes has re-derived the settings from their approval and trials.
  // Show exactly which labels will cross the window boundary.
  const labels =
    projection === 'labels'
      ? (first.identity.settingsProposal as SettingsProposal).controls.map((c) => c.title)
      : undefined
  if (labels) {
    check(
      labels.every((s) => !/[=\u2028\u2029]/u.test(s)) &&
        new Set(labels.map((s) => s.normalize('NFC'))).size === labels.length,
      'COMPOSE_SOURCE',
    )
  }
  const preview = {
    plan,
    pins: [refs.first.pin, refs.second.pin],
    applications: [a.file, b.file],
    binding: {
      from: projection === 'labels' ? 'first.controls' : 'first.text',
      ...(labels && { labels, format: 'label=value, one per line' }),
      to: 'second.' + document + '.value',
      verification: 'both-windows+resource',
    },
    inputSchema: {
      ...first.actions[1]!.inputSchema,
      properties,
      required: Object.keys(properties),
    },
    samples: samples.map((row) => ({
      input: Object.fromEntries(fields.map((f) => [f.parameter, row[f.tool]!])),
    })),
  }
  const approval = hash(
    JSON.stringify([
      VERSION,
      'discover-state',
      refs.first.directory,
      refs.second.directory,
      refs.image,
      refs.withImage,
      preview,
    ]),
  )
  return { ...preview, approval }
}

type Preview = ReturnType<typeof discoveryPlan>
function calibrationDigest(approval: string, inputHash: string, outputHash: string, trace: string) {
  return hash(JSON.stringify([approval, inputHash, outputHash, trace]))
}

// Reproduce the proposal on each connection from the two pinned sources.
// Opening an already published service must never execute discovery trials.
export function verifyDiscovery(s: ChainSource, first: Manifest, second: Manifest) {
  const spec = discoveryPlan(s, first, second)
  const { state } = s.plan
  check(
    state &&
      state.discovery?.approval === spec.approval &&
      state.discovery.projection === spec.plan.state.projection &&
      same(state.fields, spec.plan.state.fields) &&
      s.plan.second === spec.plan.second &&
      s.plan.name === spec.plan.name,
    'COMPOSE_PROOF',
  )
  for (const [i, w] of [s.demo, s.check].entries()) {
    check(
      w.inputSha256 === inputSha256(spec.samples[i]!.input) &&
        w.outputSha256 === w.handoffSha256 &&
        w.digest === calibrationDigest(spec.approval, w.inputSha256, w.outputSha256, w.traceSha256),
      'COMPOSE_PROOF',
    )
  }
}

export async function readDesktop(app: LiveApp) {
  const reader = app.tools.find((t) => t.name === 'desktop_read' && !t.mutates)
  check(reader, 'COMPOSE_SOURCE')
  return reader.run({})
}

// Capture actual initial views only after approval. Each of the two trials
// gets its own new pair. The sealed service repeats both over MCP stdio.
export async function trySettings(
  preview: Preview,
  open: () => Promise<{ first: LiveApp; second: LiveApp }>,
) {
  const { plan, approval, samples, pins } = preview
  const { fields, projection } = plan.state
  async function trial(index: number, expected?: StatePlan) {
    const apps = await open()
    try {
      const start = stateView.parse(await readDesktop(apps.first))
      const blank = documentView.parse(await readDesktop(apps.second))
      if (preview.binding.labels)
        check(
          same(
            preview.binding.labels,
            start.controls.map((c) => c.label),
          ),
          'COMPOSE_SOURCE',
        )
      const state = statePlan.parse({
        start: stateStamp(start),
        blank: stateStamp(blank),
        fields,
        discovery: { approval, projection },
      })
      check(!expected || same(expected, state), 'COMPOSE_PROOF')
      const { first, second } = bindState(apps.first, apps.second, state, plan.second)
      await first.blank()
      await second.blank()
      const { input } = samples[index]!
      const want = fields.reduce((view, f) => changeState(view, f.tool, input[f.parameter]), start)
      const text = projectState(want, undefined, projection === 'labels')
      const left = await first.run(input)
      check(left.text === text && left.stamp === stateStamp(want), 'COMPOSE_REPLAY')
      const right = await second.run({ value: left.text })
      check(
        right.text === text &&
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
        digest: calibrationDigest(approval, inputSha256(input), hash(text), trace),
      }
      return { state, example }
    } finally {
      await dispose(apps)
    }
  }
  const a = await trial(0)
  const b = await trial(1, a.state)
  check(a.example.output !== b.example.output, 'COMPOSE_EXAMPLES')
  return { state: a.state, trials: [a.example, b.example] as [typeof a.example, typeof b.example] }
}
