import { prepareInline, isInline } from './inline.js'
import { parseTableExamples } from '../table/examples.js'
import { loadTools, learned, type Capability } from '../capability.js'
import { isWrite, type Policy } from '../catalog.js'
import { resolveGrants } from '../grants.js'
import { importRpc } from '../rpc/index.js'
import { importGraphql } from '../graphql/index.js'
import { importSpec, importSpecLookup } from '../spec/index.js'
import { learnJson } from '../json/index.js'
import { learnTableExamples } from '../table/index.js'
import { prepareWizard } from '../wizard/index.js'
import { discoverWidget } from '../widget/index.js'
import { maxCandidates, type Project } from './project.js'

export type Grants = Policy & {
  lesson?: boolean
  allowOperation?: string[]
  allowPythonCandidate?: string[]
  agreeAs?: string
  discover?: boolean
  confirmSamples?: boolean
  keepExamples?: boolean
  recorded?: boolean
  confirmWizard?: boolean
  confirmWidget?: boolean
  confirmRead?: boolean
  confirmRpcRebind?: boolean
}
export function declarationKey({ from: _, ...source }: Project['sources'][number]) {
  // Local to one invocation. Task wiring is still checked independently.
  return JSON.stringify(source)
}
export function requireReadOnly(policy: Grants, samples = true) {
  if (
    (samples && !policy.confirmSamples) ||
    policy.allowWrite.length ||
    policy.writeJournal !== undefined ||
    policy.workflow?.length ||
    policy.team !== undefined ||
    policy.pin !== undefined ||
    policy.readback?.length
  )
    throw new Error('GENERATE_REQUIRES_READ_ONLY_BASE')
}
export async function prepareSources(
  directory: string,
  project: Project,
  policy: Grants,
  shared?: Map<string, Capability>,
) {
  requireReadOnly(policy)
  if (!project.sources.length) {
    if (!policy.discover) throw new Error('GENERATE_DISCOVERY_REQUIRES_CONSENT')
    const { authorize, scope } = await resolveGrants(policy)
    const approved = authorize(await loadTools(directory))
    if (!approved.length || approved.length > maxCandidates)
      throw new Error('GENERATE_DISCOVERY_SIZE')
    const names = [project.name, 'input', ...approved.map((t) => t.name)].map((n) =>
      n.toLowerCase(),
    )
    if (new Set(names).size !== names.length || approved.some(isWrite))
      throw new Error('GENERATE_DISCOVERY_SCOPE')
    return async () => ({ approved, scope })
  }
  const names = project.sources.map((s) => s.name)
  if (
    policy.only?.length &&
    (names.some((n) => !policy.only!.includes(n)) || policy.only.some((n) => !names.includes(n)))
  )
    throw new Error('GENERATE_SCOPE')
  const existing = project.sources.filter((s) => s.kind === 'catalog').map((s) => s.name)
  const grants = await resolveGrants(policy)
  const { authorize, scope } = grants
  const tools: Capability[] = []
  const pending = new Map<string, () => Promise<Capability>>()
  if (existing.length) {
    const loaded = (await loadTools(directory)).filter((t) => existing.includes(t.name))
    if (loaded.some(isWrite)) throw new Error('GENERATE_WRITE_FORBIDDEN')
    tools.push(...authorize(loaded, existing))
  }
  // Resolve *all* grants and offline documents before the first demonstration.
  for (const source of project.sources) {
    if (source.kind === 'catalog') continue
    if (isInline(source)) {
      pending.set(source.name, await prepareInline(source, policy, grants))
      continue
    }
    const origin = source.kind === 'spec' ? source.origin : new URL(source.url).origin
    if (!policy.allowOrigin.includes(origin)) throw new Error('GENERATE_ORIGIN_REQUIRED')
    if (source.kind === 'wizard') {
      if (!policy.confirmWizard) throw new Error('GENERATE_CONFIRM_WIZARD')
      const learn = prepareWizard(source.url, source.examples)
      pending.set(source.name, async () => learned({ name: source.name, ...(await learn()) }))
      continue
    }
    if (source.kind === 'widget' && !policy.confirmWidget)
      throw new Error('GENERATE_CONFIRM_WIDGET')
    if ((source.kind === 'json' || source.kind === 'table') && !policy.confirmRead)
      throw new Error('GENERATE_CONFIRM_READ')
    if (source.kind === 'table') parseTableExamples(source.examples)
    if (source.kind === 'rpc' && !policy.allowRpc?.includes(source.name))
      throw new Error('GENERATE_RPC_REQUIRED')
    if (source.kind === 'spec' || source.kind === 'graphql' || source.kind === 'rpc') {
      const compiled =
        source.kind === 'spec'
          ? source.lookupKey
            ? importSpecLookup(source.document, origin, source.operation, source.lookupKey)
            : importSpec(source.document, origin, [source.operation])
          : source.kind === 'rpc'
            ? importRpc(source.document, source.url, [source.operation])
            : importGraphql(source.sdl, source.url, [source.operation])
      if (compiled.tools.length !== 1 || compiled.tools[0]!.name !== source.name)
        throw new Error('GENERATE_OPERATION')
      tools.push(learned(compiled.tools[0]!))
    }
  }
  return async () => {
    for (const source of project.sources) {
      const prepare = pending.get(source.name)
      if (prepare) {
        const key = declarationKey(source)
        const result = shared?.get(key) ?? (await prepare())
        shared?.set(key, result)
        tools.push(result)
        continue
      }
      if (source.kind !== 'json' && source.kind !== 'widget' && source.kind !== 'table') continue
      const key = declarationKey(source)
      const result =
        shared?.get(key) ??
        learned({
          name: source.name,
          ...(source.kind === 'json'
            ? (await learnJson(source.url, source.examples)).spec
            : source.kind === 'table'
              ? await learnTableExamples(source.url, source.examples)
              : await discoverWidget(source.url, { examples: source.examples })),
        })
      shared?.set(key, result)
      tools.push(result)
    }
    const approved = authorize(tools, names)
    const fields = new Set(Object.keys(project.examples[0]!.input).map((k) => 'input.' + k))
    for (const { name, contract } of approved) {
      if (!('outputs' in contract)) throw new Error('GENERATE_UNSUPPORTED_SOURCE')
      for (const field of contract.outputs) fields.add(name + '.' + field.name)
    }
    for (const s of project.sources)
      if (
        s.from?.some(
          (f) =>
            !fields.has(f) || ((project.maxUsesPerTool ?? 1) === 1 && f.startsWith(s.name + '.')),
        )
      )
        throw new Error('GENERATE_INVALID_FLOW')
    return {
      approved,
      scope,
    }
  }
}
