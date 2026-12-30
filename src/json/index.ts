import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { at, endpoint, readBatch, rows, type Batch } from './read.js'
import {
  JsonFailure,
  exampleFile,
  segment,
  text,
  validValue,
  inputFields,
  outputFields,
  jsonContract,
  type Examples,
  type JsonContract,
  type Projection,
  type Row,
  type Paging,
} from './contract.js'

type Args = Record<string, string>
type Example = Examples[number]
type Column = Projection['kind']
const asRows = (e: Example) => (Array.isArray(e.output) ? e.output : [e.output])
const keys = (o: object) => Object.keys(o).sort()
const queryOf = (e: Example) => e.query ?? e.input

// Collect only named properties. Never learn an array index, a literal example
// value, a response-provided URL, or a path selected by the caller at runtime.
function pointers(root: unknown, arrays: boolean) {
  const out: string[] = []
  let budget = 512
  function visit(item: unknown, pointer: string, depth: number) {
    if (--budget < 0) throw new JsonFailure('LIMIT')
    if (Array.isArray(item)) {
      if (arrays) out.push(pointer)
      return
    }
    if (item !== null && typeof item === 'object') {
      if (depth >= 8) return
      const entries = Object.entries(item)
      if (entries.length > 256) throw new JsonFailure('LIMIT')
      for (const [key, child] of entries)
        if (segment.safeParse(key).success) visit(child, pointer + '/' + key, depth + 1)
    } else if (!arrays && pointer && item !== null) out.push(pointer)
  }
  visit(root, '', 0)
  return out
}
function validate(examples: Examples, paging?: Paging) {
  const first = examples[0]!
  const fields = keys(first.input),
    params = keys(queryOf(first))
  const list = Array.isArray(first.output)
  const training = examples.slice(0, -1)
  const output = training.flatMap(asRows)[0]
  if (
    !output ||
    !fields.length ||
    fields.length > 12 ||
    params.length !== fields.length ||
    (paging && (!list || params.includes(paging.page) || params.includes(paging.perPage)))
  )
    throw new JsonFailure('INPUT')
  const columns = keys(output)
  if (
    !columns.length ||
    columns.length > (list ? 14 : 16) ||
    (list && columns.some((k) => ['count', 'rows'].includes(k)))
  )
    throw new JsonFailure('FIELDS')
  const seen = new Set<string>()
  for (const e of examples) {
    const key = JSON.stringify(fields.map((k) => e.input[k]))
    if (
      !same(fields, keys(e.input)) ||
      !same(params, keys(queryOf(e))) ||
      (e.query === undefined) !== (first.query === undefined) ||
      seen.has(key) ||
      Array.isArray(e.output) !== list
    )
      throw new JsonFailure('EXAMPLES')
    seen.add(key)
    for (const row of asRows(e))
      if (!same(columns, keys(row)) || columns.some((k) => typeof row[k] !== typeof output[k]))
        throw new JsonFailure('FIELDS')
  }
  const query = fields.map((name) => {
    if (new Set(training.map((e) => e.input[name])).size < 2)
      throw new JsonFailure('INSUFFICIENT_VARIATION')
    if (!first.query) return name
    const matches = params.filter((k) => training.every((e) => e.input[name] === queryOf(e)[k]))
    if (matches.length !== 1) throw new JsonFailure('AMBIGUOUS_QUERY')
    return matches[0]!
  })
  if (
    new Set(query).size !== query.length ||
    examples.some((e) => fields.some((f, i) => e.input[f] !== queryOf(e)[query[i]!]))
  )
    throw new JsonFailure('QUERY_MISMATCH')
  const expected = training.flatMap(asRows)
  if (
    training.filter((e) => asRows(e).length > 0).length < 2 ||
    columns.some((name) => new Set(expected.map((r) => r[name])).size < 2)
  )
    throw new JsonFailure('INSUFFICIENT_VARIATION')
  return { training, list, fields, query, columns, expected }
}

function infer(batches: Batch[], layout: ReturnType<typeof validate>, pagination?: Paging) {
  const { training, expected, list, columns } = layout
  const candidates = list ? pointers(batches[0]!.documents[0], true) : [undefined]
  if (candidates.length > 32) throw new JsonFailure('LIMIT')
  const answers: { collection?: string; columns: Projection[] }[] = []
  let ambiguous = false
  for (const collection of candidates) {
    let actual: unknown[] = []
    try {
      const groups = batches.map((b) => rows(b, collection, pagination))
      if (groups.some((g, i) => g.length !== asRows(training[i]!).length)) continue
      actual = groups.flat()
    } catch (e) {
      if (e instanceof JsonFailure) continue
      throw e
    }
    const paths = pointers(actual[0], false)
    const choices = columns.map((name) =>
      paths.filter((path) => actual.every((row, i) => at(row, path) === expected[i]![name])),
    )
    if (choices.some((c) => !c.length)) continue
    if (choices.some((c) => c.length !== 1)) {
      ambiguous = true
      continue
    }
    const pathList = choices.map((c) => c[0]!)
    if (new Set(pathList).size !== pathList.length) {
      ambiguous = true
      continue
    }
    answers.push({
      ...(collection === undefined ? {} : { collection }),
      columns: columns.map((name, i) => ({
        name,
        pointer: pathList[i]!,
        kind: typeof expected[0]![name] as Column,
      })),
    })
  }
  if (ambiguous || answers.length > 1) throw new JsonFailure('AMBIGUOUS_OUTPUT')
  if (!answers.length) throw new JsonFailure('NO_MAPPING')
  return answers[0]!
}
function project(batch: Batch, c: JsonContract) {
  const data = rows(batch, c.collection, c.pagination).map((raw) => {
    const row: Row = {}
    for (const entry of c.columns) {
      const v = at(raw, entry.pointer)
      if (!validValue(v, entry.kind)) throw new JsonFailure('FIELD_DRIFT')
      row[entry.name] = v
    }
    return row
  })
  const list = c.collection !== undefined
  const result: Args = {}
  if (list) {
    result.count = String(data.length)
    result.rows = JSON.stringify(data)
    if (result.rows.length > 4096) throw new JsonFailure('LIMIT')
  }
  for (const { name } of c.columns) result[name] = data.length === 1 ? String(data[0]![name]) : ''
  return { result, data }
}

async function observe(url: string, c: JsonContract, input: Args) {
  const parsed = z
    .strictObject(Object.fromEntries(c.inputs.map((f) => [f.name, text])))
    .safeParse(input)
  if (!parsed.success) throw new JsonFailure('INPUT')
  const query = Object.fromEntries(c.inputs.map((f, i) => [c.query[i]!, parsed.data[f.name]!]))
  const batch = await readBatch(url, query, c.pagination)
  return { ...project(batch, c), requests: batch.documents.length }
}
export async function learnJson(url: string, request: unknown) {
  const { origin, path } = endpoint(url)
  const parsed = exampleFile.safeParse(request)
  if (!parsed.success) throw new JsonFailure('EXAMPLES')
  const { examples, pagination } = parsed.data
  const layout = validate(examples, pagination)
  const batches: Batch[] = []
  for (const example of layout.training)
    batches.push(await readBatch(url, queryOf(example), pagination))
  if (pagination && !batches.some((b) => b.documents.length > 1))
    throw new JsonFailure('UNTESTED_PAGINATION')
  const mapping = infer(batches, layout, pagination)
  const contract = jsonContract.parse({
    provider: 'json',
    inputs: inputFields(layout.fields),
    query: layout.query,
    outputs: outputFields(layout.list, mapping.columns),
    ...mapping,
    ...(pagination ? { pagination } : {}),
    training: layout.training.length,
    heldOut: 1,
  })
  for (const [i, batch] of batches.entries()) {
    if (!same(project(batch, contract).data, asRows(examples[i]!)))
      throw new JsonFailure('TRAINING')
  }
  const last = examples.at(-1)!
  const fresh = await observe(url, contract, last.input)
  if (!same(fresh.data, asRows(last))) throw new JsonFailure('HOLDOUT')
  return {
    spec: { origin, path, contract },
    report: {
      training: contract.training,
      heldOut: 1,
      requests: batches.reduce((n, b) => n + b.documents.length, fresh.requests),
      paginated: !!pagination,
      fields: contract.columns.map((c) => c.name),
      authorization: 'none',
    },
  }
}

export async function runJson(url: string, c: JsonContract, input: Args) {
  try {
    return (await observe(url, jsonContract.parse(c), input)).result
  } catch (e) {
    const { ExecutionFailure } = await import('../browser.js')
    throw new ExecutionFailure(e instanceof JsonFailure ? e.message : 'JSON_RESPONSE')
  }
}
export function describeJson(c: JsonContract) {
  return (
    'GET a local JSON response and project ' +
    c.columns.map((i) => i.name).join(', ') +
    (c.collection === undefined
      ? '.'
      : ' as JSON rows and count. Individual values are populated for a single match only.') +
    (c.pagination ? ' Read up to ' + c.pagination.maxPages + ' numbered pages.' : '')
  )
}
