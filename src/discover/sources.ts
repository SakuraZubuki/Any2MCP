import { isWrite } from '../catalog.js'
import { loadTools } from '../capability.js'
import { resolveGrants } from '../grants.js'
import { requireReadOnly } from '../generate/sources.js'
import { prepareSpecRelations } from '../spec/relations.js'
import { datasetRelations } from '../dataset/relations.js'
import { tableRelations } from '../table/relations.js'
import { withClient } from '../client.js'
import { openCatalog } from './catalog.js'
import type { Relation } from './edges.js'
import type { Edge, DiscoveryPolicy, Request, Source } from './request.js'
import type { Counters } from './route.js'

export async function withEdges<T>(
  request: Request,
  directory: string,
  policy: DiscoveryPolicy,
  stats: Counters,
  action: (edges: Edge[]) => Promise<T>,
) {
  requireReadOnly(policy)
  if (!policy.confirmHandoffs) throw new Error('DISCOVER_HANDOFF_CONSENT')
  const grants = await resolveGrants(policy)
  const groups = new Set<string>()
  const unique = (key: string) => {
    if (groups.has(key)) throw new Error('DISCOVER_DUPLICATE_SOURCE')
    groups.add(key)
  }
  const names: string[] = []
  const plans: Array<{ id: number; source: Source; load?: () => Promise<Relation[]> }> = []
  // No loads, external calls or browser launches until the entire pool,
  // including supplied documents and catalog names, is approved.
  for (const [i, source] of request.sources.entries()) {
    const id = i + 1
    if (source.kind === 'catalog') {
      if (!policy.only?.includes(source.name)) throw new Error('DISCOVER_ONLY_REQUIRED')
      names.push(source.name)
      plans.push({ id, source })
    } else if (source.kind === 'dataset') {
      const digests = source.snapshot ? [source.snapshot] : [...grants.datasets.keys()].sort()
      if (!digests.length) throw new Error('DISCOVER_DATASET_REQUIRED')
      for (const digest of digests) {
        const grant = grants.datasets.get(digest)
        if (!grant) throw new Error('DISCOVER_DATASET_REQUIRED')
        unique('dataset:' + digest)
        plans.push({
          id,
          source: { kind: 'dataset', snapshot: digest },
          load: () => datasetRelations(grant.file, digest),
        })
      }
    } else {
      if (!policy.confirmRead) throw new Error('DISCOVER_CONFIRM_READ')
      const origin = source.kind === 'spec' ? source.origin : new URL(source.url).origin
      if (!policy.allowOrigin.includes(origin)) throw new Error('DISCOVER_ORIGIN_REQUIRED')
      if (source.kind === 'spec') {
        for (const operation of source.candidates) {
          if (!policy.allowOperation?.includes(operation))
            throw new Error('DISCOVER_OPERATION_REQUIRED')
          unique('spec:' + origin + ':' + operation)
        }
        plans.push({
          id,
          source,
          load: prepareSpecRelations(source.document, origin, source.candidates),
        })
      } else {
        unique('table:' + source.url)
        plans.push({ id, source, load: () => tableRelations(source.url) })
      }
    }
  }
  if (plans.length > 32) throw new Error('DISCOVER_POOL_LIMIT')
  if (policy.only?.some((name) => !names.includes(name))) throw new Error('DISCOVER_ONLY_MISMATCH')
  async function run(catalog?: Awaited<ReturnType<typeof openCatalog>>) {
    const edges: Edge[] = []
    for (const { id, source, load } of plans) {
      if (source.kind === 'catalog') {
        edges.push(...catalog!.entries.get(source.name)!(id))
      } else
        for (const relation of await load!()) {
          const group =
            source.kind === 'spec'
              ? 'spec:' + source.origin + ':' + relation.position.operation
              : source.kind === 'table'
                ? 'table:' + source.url + ':' + relation.position.schema
                : 'dataset:' + source.snapshot
          edges.push({ ...relation, id, source, group })
        }
      if (edges.length > 32768) throw new Error('DISCOVER_POOL_LIMIT')
    }
    const result = await action(edges)
    await catalog?.stable()
    return result
  }
  if (!names.length) return run()
  const existing = (await loadTools(directory)).filter((t) => names.includes(t.name))
  if (existing.some(isWrite)) throw new Error('DISCOVER_WRITE_FORBIDDEN')
  const tools = grants.authorize(existing, names)
  if (tools.length !== names.length || !names.every((n) => tools.some((t) => t.name === n)))
    throw new Error('DISCOVER_CATALOG_SCOPE')
  return withClient(directory, grants.scope(tools), async (client) =>
    run(await openCatalog(client, tools, stats, request.maxCalls)),
  )
}
