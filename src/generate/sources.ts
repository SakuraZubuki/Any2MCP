import { loadTools, learned, type Capability } from '../capability.js'
import { authorizedTools, isWrite, type Policy } from '../catalog.js'
import { bindings } from '../filter/profile.js'
import { loadNativeSources } from '../native/index.js'
import { importGraphql } from '../graphql/index.js'
import { importSpec } from '../spec/index.js'
import { learnJson } from '../json/index.js'
import { discoverWidget } from '../widget/index.js'
import { restrict } from '../team/contract.js'
import type { Project } from './project.js'

export type Grants = Policy & {
  confirmSamples?: boolean
  confirmWidget?: boolean
  confirmRead?: boolean
}
export async function prepareSources(directory: string, project: Project, policy: Grants) {
  if (
    !policy.confirmSamples ||
    policy.allowWrite.length ||
    policy.writeJournal !== undefined ||
    policy.workflow?.length ||
    policy.team !== undefined ||
    policy.pin !== undefined ||
    policy.readback?.length
  )
    throw new Error('GENERATE_REQUIRES_READ_ONLY_BASE')
  const names = project.sources.map((s) => s.name)
  if (
    policy.only?.length &&
    (names.some((n) => !policy.only!.includes(n)) || policy.only.some((n) => !names.includes(n)))
  )
    throw new Error('GENERATE_SCOPE')
  const existing = project.sources.filter((s) => s.kind === 'catalog').map((s) => s.name)
  const files = policy.allowFilter ?? []
  const profiles = await bindings(files)
  const native = await loadNativeSources(policy.allowNative ?? [])
  const profilePaths = new Map([...profiles.keys()].map((id, i) => [id, files[i]!]))
  const nativePaths = new Map([...native].map(([id, v]) => [id, v.file]))
  const tools: Capability[] = []
  if (existing.length) {
    const loaded = (await loadTools(directory)).filter((t) => existing.includes(t.name))
    if (loaded.some(isWrite)) throw new Error('GENERATE_WRITE_FORBIDDEN')
    tools.push(...authorizedTools(loaded, { ...policy, only: existing }, profiles, native))
  }
  // Resolve *all* grants and offline documents before the first demonstration.
  for (const source of project.sources) {
    if (source.kind === 'catalog') continue
    const origin = source.kind === 'spec' ? source.origin : new URL(source.url).origin
    if (!policy.allowOrigin.includes(origin)) throw new Error('GENERATE_ORIGIN_REQUIRED')
    if (source.kind === 'widget' && !policy.confirmWidget)
      throw new Error('GENERATE_CONFIRM_WIDGET')
    if (source.kind === 'json' && !policy.confirmRead) throw new Error('GENERATE_CONFIRM_READ')
    if (source.kind === 'spec' || source.kind === 'graphql') {
      const compiled =
        source.kind === 'spec'
          ? importSpec(source.document, origin, [source.operation])
          : importGraphql(source.sdl, source.url, [source.operation])
      if (compiled.tools.length !== 1 || compiled.tools[0]!.name !== source.name)
        throw new Error('GENERATE_OPERATION')
      tools.push(learned(compiled.tools[0]!))
    }
  }
  return async () => {
    for (const source of project.sources) {
      if (source.kind === 'json')
        tools.push(
          learned({ name: source.name, ...(await learnJson(source.url, source.examples)).spec }),
        )
      if (source.kind === 'widget')
        tools.push(
          learned({
            name: source.name,
            ...(await discoverWidget(source.url, { examples: source.examples })),
          }),
        )
    }
    const approved = authorizedTools(tools, { ...policy, only: names }, profiles, native)
    const fields = new Set(Object.keys(project.examples[0]!.input).map((k) => 'input.' + k))
    for (const { name, contract } of approved) {
      if (!('outputs' in contract)) throw new Error('GENERATE_UNSUPPORTED_SOURCE')
      for (const field of contract.outputs) fields.add(name + '.' + field.name)
    }
    for (const s of project.sources)
      if (s.from?.some((f) => !fields.has(f) || f.startsWith(s.name + '.')))
        throw new Error('GENERATE_INVALID_FLOW')
    return {
      approved,
      scope: (tools: Capability[]) => restrict(tools, policy, profilePaths, nativePaths),
    }
  }
}
