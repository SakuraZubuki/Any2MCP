import { mkdir, mkdtemp, lstat, rm } from 'node:fs/promises'
import { resolve, dirname, join } from 'node:path'
import type { Capability } from '../capability.js'
import { isWrite } from '../catalog.js'
import { resolveGrants } from '../grants.js'
import { inferBundle } from '../generate/index.js'
import { deploy, save } from '../generate/deploy.js'
import { publish } from '../publish.js'
import { review } from './review.js'
import { receipt } from './history.js'
import type { Options } from './lesson.js'
export { previewAdapt } from './review.js'

type Execution = Options & {
  pin: string
  out: string
  confirmRun?: boolean
  confirmSamples?: boolean
}
export async function adapt(file: string, o: Execution) {
  if (!o.confirmSamples) throw new Error('ADAPT_CONFIRM_SAMPLES')
  const dest = resolve(o.out)
  if (
    await lstat(dest).catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return null
    })
  )
    throw new Error('ADAPT_DESTINATION_EXISTS')
  const { project, plans, preview, policy } = await review(file, o)
  if (o.pin !== preview.pin) throw new Error('ADAPT_PIN')
  if (!preview.ready) throw new Error('ADAPT_CANDIDATE')
  if (preview.confirmRun && !o.confirmRun) throw new Error('ADAPT_CONFIRM_RUN')

  const { authorize, scope } = await resolveGrants(policy)
  const tools: Capability[] = []
  // A reviewed provider has exactly one learner. Failure never widens
  // authority, changes the provider, or reuses the last example for selection.
  for (const [i, plan] of plans.entries()) {
    const tool = await plan.teach()
    const expected = preview.sources[i]!
    if (
      isWrite(tool) ||
      tool.name !== expected.name ||
      tool.contract.provider !== expected.provider ||
      ('sourceDigest' in tool.contract && tool.contract.sourceDigest !== expected.sourceDigest)
    )
      throw new Error('ADAPT_CHANGED')
    tools.push(tool)
  }
  const approved = authorize(
    tools,
    project.sources.map((s) => s.name),
  )
  // Translate the lesson's public output aliases only for scalar adapters.
  // from remains a limit on data flow, never a hint to ignore.
  const aliases = new Map<string, string>()
  for (const [i, t] of tools.entries()) {
    if (!('outputs' in t.contract)) throw new Error('ADAPT_FIELDS')
    const labels = preview.sources[i]!.outputs
    const outputs = t.contract.outputs.map((f) => f.name)
    if (labels.length !== outputs.length) throw new Error('ADAPT_FIELDS')
    for (const k of labels) {
      if (outputs.length !== 1 && !outputs.includes(k)) throw new Error('ADAPT_FIELDS')
      aliases.set(t.name + '.' + k, t.name + '.' + (outputs.length === 1 ? outputs[0] : k))
    }
  }
  for (const source of project.sources) {
    source.from = source.from?.map((key) => aliases.get(key) ?? key)
  }
  await mkdir(dirname(dest), { recursive: true, mode: 0o700 })
  const temp = await mkdtemp(join(dirname(dest), '.any2mcp-adapt-'))
  try {
    const stage = join(temp, 'bundle')
    const { workflow, selected, scoped, evidence } = await inferBundle(
      project,
      async () => ({ approved, scope }),
      join(temp, 'search'),
    )
    const { report } = await deploy(project, workflow, selected, scoped, stage, dest, {
      ...evidence,
      adapt: preview,
    })
    await save(join(stage, 'adapt.json'), receipt(preview, report))
    await publish(stage, dest)
    return report
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
