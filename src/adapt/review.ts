import { VERSION } from '../version.js'
import { fingerprint } from '../jsdoc/contract.js'
import type { Policy } from '../catalog.js'
import { local } from './local.js'
import { previewWeb, prepareWeb } from './web.js'
import { routeLesson, type Options, type Slot, type Target } from './lesson.js'
import { previous, compare } from './history.js'

async function inspect(t: Target, s: Slot) {
  if (!t.web) return local(t, s)
  const summary = await previewWeb(t.address)
  return { summary, teach: prepareWeb(t.address, t.name, s.examples, summary) }
}
type Plan = Awaited<ReturnType<typeof inspect>>
function policy(targets: Target[], plans: Plan[]): Policy {
  const of = (provider: string) => targets.filter((_, i) => plans[i]!.summary.provider === provider)
  const paths = (provider: string) => [...new Set(of(provider).map((t) => t.address))]
  return {
    allowWrite: [],
    allowOrigin: [...new Set(targets.filter((t) => t.web).map((t) => new URL(t.address).origin))],
    allowDataset: paths('dataset'),
    allowSheet: paths('sheet'),
    allowSheetTool: of('sheet').map((t) => t.name),
    allowPython: paths('python'),
    allowFunction: of('python').map((t) => t.name),
    allowJsdoc: paths('jsdoc'),
    allowExport: [...new Set(of('jsdoc').flatMap((t) => t.candidates))],
    allowWasm: paths('wasm'),
  }
}
export async function review(file: string, o: Options) {
  const { project, slots, targets } = await routeLesson(file, o)
  const lessonDigest = fingerprint({ project, slots })
  const prior = await previous(o.previous, lessonDigest)
  const plans: Plan[] = []
  // Validate the complete local scope before the first authorized GET.
  for (const web of [false, true])
    for (const [i, t] of targets.entries())
      if (t.web === web) plans[i] = await inspect(t, slots[i]!)
  const sources = plans.map(({ summary }, i) => {
    const { name, address, candidates } = targets[i]!
    const { examples, from } = slots[i]!
    const needsCandidate =
      (summary.provider === 'python' || summary.provider === 'jsdoc') && !candidates.length
    return {
      name,
      ...summary,
      locationDigest: fingerprint(address),
      candidates,
      needsCandidate,
      run: summary.provider !== 'dataset' && summary.provider !== 'table',
      inputs: Object.keys(examples[0]!.input),
      outputs: Object.keys(examples[0]!.output),
      training: summary.provider === 'jsdoc' ? summary.documented : examples.length - 1,
      heldOut: 1,
      from,
    }
  })
  const trace = {
    version: 1,
    engine: VERSION,
    name: project.name,
    lessonDigest,
    sources,
    training: project.examples.length - 1,
    heldOut: 1,
    maxCalls: project.maxCalls,
    maxSteps: project.maxSteps,
    confirmRun: sources.some((s) => s.run),
    confirmRead: targets.some((t) => t.web),
    ready: !sources.some((s) => s.needsCandidate),
    ...compare(prior, sources),
  }
  return {
    project,
    plans,
    policy: policy(targets, plans),
    preview: { ...trace, pin: fingerprint(trace) },
  }
}
export async function previewAdapt(file: string, o: Options) {
  return (await review(file, o)).preview
}
