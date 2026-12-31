import type { Relation } from '../discover/edges.js'
import { exampleCandidates } from './compile.js'
import { indexRows, readCandidate } from './read.js'

// Keep the exact index private. Each column has its own identity even if two
// columns happen to contain identical values in this snapshot.
export function prepareSpecRelations(
  document: unknown,
  origin: string,
  approved: string[],
): () => Promise<Relation[]> {
  const { groups } = exampleCandidates(document, origin, approved)
  return async () => {
    const relations: Relation[] = []
    for (const group of groups) {
      // Every possible key in this group refers to the same no-parameter GET.
      // An unreadable candidate invalidates the batch, never just one edge.
      const rows = await readCandidate(origin, group[0]!).catch(() => {
        throw new Error('SPEC_RELATIONS_UNAVAILABLE')
      })
      for (const c of group) {
        const key = c.lookup!.key
        const index = indexRows(rows, key)
        if (!index) continue
        for (const { name: column } of c.outputs) {
          relations.push(
            Object.freeze({
              position: Object.freeze({ operation: c.operation, key, column }),
              read: (value: string) => index.get(value)?.[column],
              keys: () => index.keys(),
            }),
          )
        }
      }
    }
    return relations
  }
}
