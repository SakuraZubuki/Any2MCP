import type { Relation } from '../discover/edges.js'
import { inspectTable } from './dom.js'
import { Failure, projectionSchema, projectionTarget, render, sensitive } from './examples.js'

const budget = { cells: 16_000, characters: 256 * 1024, relations: 512 }
const clean = (s: string) => !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(s)
const normalize = (s: string) => s.normalize('NFC').replace(/\s+/gu, ' ').trim()

// The caller checks the user's origin grants before reaching this function.
// Values live only in closures. Each unique key column gets one shared index,
// with distinct edges for all eligible outputs, even coincident vectors.
export async function tableRelations(url: string): Promise<Relation[]> {
  const { origin, path } = projectionTarget(url)
  return render(origin + path, async (page) => {
    const survey = await page.evaluate(inspectTable, { relations: 'survey' as const })
    if ('error' in survey || !survey.descriptors) throw new Failure('TABLE_LIMIT')
    const relations: Relation[] = []
    let { cells, characters } = budget
    for (const { index, caption, headings } of survey.descriptors) {
      if (sensitive(caption, headings)) continue
      const labels = caption === null ? headings : [caption, ...headings]
      if (labels.some((s) => s.length > 120 || !clean(s))) continue
      const data = await page.evaluate(inspectTable, {
        caption,
        headings,
        relations: { index, cells, characters },
      })
      if ('error' in data) {
        if (data.error === 'TABLE_LIMIT' || data.error === 'TABLE_DRIFT')
          throw new Failure(data.error)
        continue
      }
      if (!data.rows?.length) continue
      const rows = data.rows
      cells -= rows.length * headings.length
      characters -= data.characters
      const schema = projectionSchema(caption, headings)
      const columns = headings.flatMap((_, j) => (rows.every((row) => clean(row[j]!)) ? [j] : []))
      for (const i of columns) {
        const byKey = new Map<string, string[]>()
        for (const row of rows) {
          const key = row[i]!
          if (!key || key.length > 256 || byKey.has(key)) break
          byKey.set(key, row)
        }
        if (byKey.size !== rows.length) continue
        for (const j of columns) {
          if (i === j) continue
          if (relations.length >= budget.relations) throw new Failure('TABLE_LIMIT')
          relations.push({
            position: { table: index + 1, key: i + 1, column: j + 1, schema },
            keys: () => byKey.keys(),
            read: (key) =>
              typeof key === 'string' && key.length <= 256
                ? byKey.get(normalize(key))?.[j]
                : undefined,
          })
        }
      }
    }
    return relations
  })
}
