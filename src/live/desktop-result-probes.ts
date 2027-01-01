import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { digest } from '../generate/project.js'
import { desktopApproval, inspect, type Candidate } from './desktop.js'
import { control, ensureDesktop as check, type DesktopView } from './desktop-host.js'
import { operationTests, proposeOperations } from './desktop-operations.js'
import { uniqueCandidates, windowCandidate } from './desktop-suggestions.js'
import { taskReader, verifyTaskContract } from './desktop-task.js'
import { proposeTask } from './desktop-task-proposal.js'
import { textReader, textContract } from './desktop-text.js'
import { findTextRoutes } from './desktop-text-search.js'
import { desktopLabel, hash, taskString, type DesktopTask } from './local.js'
import { describe, manifest, type Manifest } from './manifest.js'

type Row = { input: Record<string, string>; output: string }
type Sample = { input: Row['input']; outputSha256: string }
export type ResultProbe = { mode: 'text' | 'task'; tool: string; samples: [Sample, Sample] }

const scope = 'COMPOSE_SOURCE'
const metadata = z.object({
  initial: digest,
  bundle: z.string().min(1),
  bridgeDigest: digest,
  menus: z.array(desktopLabel).max(64).optional(),
  // Preserve the property order included in the original window digest.
  candidates: z.array(z.custom<Candidate>((c) => windowCandidate.safeParse(c).success)).max(64),
})

function pair(training: Row[], heldOut: Row[]): [Sample, Sample] {
  const sample = ({ input, output }: Row) => ({ input, outputSha256: hash(output) })
  for (const last of heldOut.slice().reverse()) {
    if (!taskString.safeParse(last.output).success) continue
    const first = training.find(
      (r) =>
        !same(r.input, last.input) &&
        r.output !== last.output &&
        taskString.safeParse(r.output).success,
    )
    if (first) return [sample(first), sample(last)]
  }
  check(false, scope)
}

export function checkedResultSource(first: Manifest) {
  const { source, identity, actions, edit, visible, explore } = manifest.parse(first)
  const { initial, candidates, menus, bundle, bridgeDigest } = metadata.parse(identity)
  check(
    source.type === 'desktop' &&
      edit &&
      !visible &&
      !explore &&
      source.trials &&
      source.selected &&
      source.approval &&
      source.approval === identity.approval &&
      source.approval === desktopApproval(source, identity) &&
      uniqueCandidates(candidates) &&
      new Set(candidates.map((c) => JSON.stringify(c.control.path))).size === candidates.length &&
      (menus ? source.menus?.every((root) => menus.includes(root)) : !source.menus),
    scope,
  )
  const { approval, selected } = source
  // Only control metadata is recoverable offline. These placeholders satisfy
  // the bridge's structural checks. Inputs must come from the verified trials.
  const view: DesktopView = {
    title: '',
    lines: [],
    menus,
    controls: candidates.map(({ control: c }) => ({
      ...c,
      disabled: false,
      ...(['multiline', 'text'].includes(c.kind)
        ? { value: '' }
        : c.kind === 'range'
          ? { value: String(c.min) }
          : ['check', 'radio'].includes(c.kind)
            ? { value: false }
            : {}),
    })),
  }
  check(
    view.controls.every(
      (c) =>
        control.safeParse(c).success &&
        (c.kind !== 'menu' || source.menus?.includes(c.groups![0]!)),
    ) && same(inspect(view), candidates),
    scope,
  )
  const chosen = selected.map((name) => {
    const item = candidates.find((c) => c.name === name)
    check(item, scope)
    return item
  })
  const base = {
    bundle,
    bridgeDigest,
    initial,
    approval,
    candidates,
    ...(source.linux
      ? { backend: 'atspi', ...source.linux, ...(source.image ? { image: source.image } : {}) }
      : {}),
    ...(menus ? { menus } : {}),
  }

  return { base, source, identity, actions, initial, candidates, chosen, selected, view }
}

async function collect(first: Manifest): Promise<ResultProbe[]> {
  const {
    base: window,
    source,
    identity,
    actions,
    initial,
    candidates,
    chosen,
    selected,
    view,
  } = checkedResultSource(first)
  const { task } = source
  const { approval } = window
  if (source.discoverText || (task && 'discover' in task))
    check(same(selected, [...selected].sort()), scope)
  const group = source.operationApproval
    ? proposeOperations(source, approval, candidates, view)
    : undefined
  const proposal =
    source.taskApproval && task && 'discover' in task
      ? proposeTask(source, approval, candidates, task)
      : undefined
  const reviewed = group ?? proposal
  if (source.operationApproval || source.taskApproval)
    check(
      reviewed &&
        reviewed.approval === (source.operationApproval ?? source.taskApproval) &&
        same(selected, reviewed.controls.map((c) => c.name).sort()) &&
        !!source.discoverText === (group?.kind === 'editor'),
      scope,
    )
  const base = {
    ...window,
    ...(group ? { operationProposal: group } : {}),
    ...(proposal ? { taskProposal: proposal } : {}),
  }
  if (source.discoverText || source.learnText) {
    const field = chosen.findIndex((c) => c.control.kind === 'multiline')
    check(
      field >= 0 &&
        (source.discoverText || field === 0) &&
        chosen.every((c, i) => i === field || c.control.kind === 'menu') &&
        candidates.every((c) => c === chosen[field] || ['text', 'menu'].includes(c.control.kind)),
      scope,
    )
    const { routes, identity: proof } = await findTextRoutes(
      selected,
      field,
      !!source.discoverText,
      initial,
      async () => {
        throw Error('DESKTOP_COMPOSE_SOURCE')
      },
      identity,
      source.retainedFrom ? 'retained' : 'search',
    )
    check(
      same(identity, { ...base, ...proof }) &&
        same(actions, describe({ tools: [textReader(), ...routes.map(textContract)] })),
      scope,
    )
    return routes.map((route) => {
      const trials =
        proof.trials ?? proof.discovery.attempts.find((t) => t.outcome === route.operation)?.trials
      check(trials && trials.length >= 2, scope)
      const rows = trials.map(({ sample, observed }) => ({
        input: { value: sample },
        output: observed,
      }))
      return { mode: 'text', tool: textContract(route).name, samples: pair([rows[0]!], [rows[1]!]) }
    })
  }

  check(task || (group && group.kind !== 'editor'), scope)
  const tests = group ? operationTests(group, chosen) : []
  const lessons: DesktopTask[] = task ? [task] : tests.map((test) => test.lesson)
  const proofs = task ? [identity.task] : identity.operations
  check(
    lessons.length &&
      Array.isArray(proofs) &&
      proofs.length === lessons.length &&
      same(identity, { ...base, ...(task ? { task: proofs[0] } : { operations: proofs }) }),
    scope,
  )
  const contracts = [taskReader()]
  const probes: ResultProbe[] = []
  const readers = new Set(
    candidates
      .filter((c) => ['text', 'multiline', 'range'].includes(c.control.kind))
      .map((c) => c.name),
  )
  for (const [i, lesson] of lessons.entries()) {
    const { contract, proof } = await verifyTaskContract(
      chosen,
      initial,
      reviewed?.finish,
      lesson,
      proofs[i],
      tests[i],
    )
    const attempts = proof.search?.attempts.flatMap((a) => a.trials) ?? []
    for (const { matches } of [...proof.proofs.flat(), ...attempts])
      check(
        same(matches, [...new Set(matches)].sort()) &&
          matches.every(
            (c) =>
              (c === 'equation' && proof.channel === 'equation' && matches.length === 1) ||
              readers.has(c) ||
              /^line:(?:0|[1-9][0-9]?|1[0-7][0-9])$/.test(c),
          ),
        scope,
      )
    contracts.push(contract)
    probes.push({
      mode: 'task',
      tool: contract.name,
      samples: pair(lesson.training, lesson.heldOut),
    })
  }
  check(same(actions, describe({ tools: contracts })), scope)
  return probes
}

export async function resultProbes(first: Manifest): Promise<ResultProbe[]> {
  try {
    return await collect(first)
  } catch {
    check(false, scope)
  }
}
