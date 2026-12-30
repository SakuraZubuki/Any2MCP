import { isDeepStrictEqual as same } from 'node:util'
import { learned, type Capability } from '../capability.js'
import { learnDataset, type DatasetSource } from '../dataset/index.js'
import { snapshot, decode } from '../dataset/reader.js'
import type { Inspection } from './inspect.js'

async function columns(source: DatasetSource) {
  const fresh = await snapshot(source.file)
  if (!same(fresh.source, source)) throw new Error('REFRESH_SOURCE_CHANGED')
  return (await decode(fresh.bytes, source.format)).headers
}

// Both snapshots must be approved and available. Never infer a new path from
// a task, a project label, local filenames or old configuration.
export async function rebind(
  { tasks, grants }: Inspection,
  pairs: string[],
  allowColumnReorder = false,
) {
  const updates = new Map<string, Capability>()
  if (!pairs.length) return updates
  const tools = tasks.flatMap((t) => t.original.tools)
  const used = new Set(
    tools.flatMap((t) => (t.contract.provider === 'dataset' ? [t.contract.sourceDigest] : [])),
  )
  const seen = new Set<string>()
  for (const pair of pairs) {
    const match = /^([a-f0-9]{64})=([a-f0-9]{64})$/.exec(pair)
    if (!match) throw new Error('REFRESH_SNAPSHOT_PAIR')
    const before = grants.datasets.get(match[1]!),
      after = grants.datasets.get(match[2]!)
    if (
      !before ||
      !after ||
      !used.has(before.sourceDigest) ||
      used.has(after.sourceDigest) ||
      seen.has(before.sourceDigest) ||
      seen.has(after.sourceDigest)
    )
      throw new Error('REFRESH_SNAPSHOT_SCOPE')
    seen.add(before.sourceDigest)
    seen.add(after.sourceDigest)
    const headers = await columns(before)
    const freshHeaders = await columns(after)
    if (
      before.format !== after.format ||
      (!same(headers, freshHeaders) &&
        (!allowColumnReorder ||
          !same([...headers].sort(), [...freshHeaders].sort()) ||
          new Set(headers).size !== headers.length))
    )
      throw new Error('REFRESH_SNAPSHOT_COLUMNS')
    // Keep column aliases in their original public order. Moving a key cannot
    // make a different, coincidentally unique column the lookup criterion.
    const position = (n: number) => freshHeaders.indexOf(headers[n - 1]!) + 1
    for (const t of tools) {
      const old = t.contract
      if (
        old.provider !== 'dataset' ||
        old.sourceDigest !== before.sourceDigest ||
        updates.has(t.evidence.fingerprint)
      )
        continue
      const { contract } = await learnDataset(after.file, t.name, {
        key: old.automatic ? undefined : headers[old.keyColumn - 1]!,
        columns: old.selected.map((n) => headers[n - 1]!),
      })
      if (
        contract.sourceDigest !== after.sourceDigest ||
        !same(contract, {
          ...old,
          sourceDigest: after.sourceDigest,
          rows: contract.rows,
          keyColumn: position(old.keyColumn),
          selected: old.selected.map(position),
        })
      )
        throw new Error('REFRESH_SNAPSHOT_INTERFACE')
      updates.set(t.evidence.fingerprint, learned({ ...t, contract }))
    }
  }
  return updates
}
