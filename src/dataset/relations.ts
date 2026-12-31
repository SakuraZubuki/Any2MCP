import type { Relation } from '../discover/edges.js'
import { DatasetError, decode, inspectKey, keyValue, snapshot } from './reader.js'

// A discovery run owns this snapshot. One index per usable key points at the
// original rows. Only the one-based column coordinates survive serialization.
export async function datasetRelations(file: string, digest: string): Promise<Relation[]> {
  if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))
    throw new DatasetError('NOT_APPROVED')
  const { source, bytes } = await snapshot(file)
  if (source.sourceDigest !== digest) throw new DatasetError('CHANGED')
  const { headers, rows } = await decode(bytes, source.format)
  const relations: Relation[] = []
  for (let key = 1; key <= headers.length; key++) {
    const checked = inspectKey(rows, key)
    if (checked.error) continue
    const { index } = checked
    const keys = () => index.keys()
    const lookup = (value: string) => {
      const normalized = typeof value === 'string' ? keyValue(value) : undefined
      return normalized === undefined ? undefined : index.get(normalized)
    }
    // Equal-valued columns are distinct explanations for a demonstration.
    for (let column = 1; column <= headers.length; column++) {
      if (column === key) continue
      relations.push({
        position: { key, column },
        keys,
        read: (value) => lookup(value)?.[column - 1],
      })
    }
  }
  return relations
}
