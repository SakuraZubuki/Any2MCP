import { z } from 'zod'
import {
  operationName,
  queryText,
  graphqlContract,
  alias,
  inputName,
  type GraphqlContract,
  type Rule,
  type Leaf,
} from './binding.js'

export { graphqlContract, isGraphqlIdentity, type GraphqlContract } from './binding.js'
export { importGraphql } from './compile.js'

const badInput = () => new Error('GRAPHQL_INVALID_INPUT')
const badData = () => new Error('GRAPHQL_INVALID_RESPONSE')
type Value = string | number | boolean
function scalar(rule: Rule, value: unknown): Value {
  switch (rule.kind) {
    case 'String':
    case 'ID':
      if (
        typeof value === 'string' &&
        !value.includes('\0') &&
        Buffer.from(value).toString() === value &&
        (rule.kind === 'ID' ? value.length > 0 && value.length <= 256 : value.length <= 4096)
      )
        return value
      break
    case 'enum':
      if (typeof value === 'string' && rule.choices.includes(value)) return value
      break
    case 'Boolean':
      if (typeof value === 'boolean') return value
      break
    case 'Int':
      if (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= -2147483648 &&
        value <= 2147483647
      )
        return value
      break
    case 'Float':
      if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  throw badData()
}

function valueFor(rule: Rule, text: string) {
  if (rule.kind === 'Int' && String(Number(text)) === text) return scalar(rule, Number(text))
  if (rule.kind === 'Float' && /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text))
    return scalar(rule, Number(text))
  if (rule.kind === 'Boolean' && (text === 'true' || text === 'false')) return text === 'true'
  return scalar(rule, text)
}

function variables(c: GraphqlContract, input: Record<string, string>) {
  try {
    const data = z
      .strictObject(
        Object.fromEntries(c.inputs.map((f) => [f.name, z.string().min(f.min).max(f.max)])),
      )
      .parse(input)
    return Object.fromEntries(
      c.parameters.map((p) => {
        const obj: Record<string, unknown> = {}
        for (const col of p.fields) {
          const value = valueFor(col.rule, data[inputName(p, col)]!)
          if (!col.keys.length) return [p.name, value]
          let parent = obj
          for (const k of col.keys.slice(0, -1)) {
            parent[k] ??= {}
            parent = parent[k] as Record<string, unknown>
          }
          parent[col.keys.at(-1)!] = value
        }
        return [p.name, obj]
      }),
    )
  } catch {
    throw badInput()
  }
}

function object(raw: unknown, keys: string[]) {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(raw, k))
  )
    throw badData()
  return raw as Record<string, unknown>
}

function project(value: unknown, fields: Leaf[]) {
  const row: Record<string, Value> = {}
  function visit(raw: unknown, leaves: Leaf[], depth: number) {
    const first = leaves[0]!
    if (depth === first.keys.length) {
      row[alias(first)] = scalar(first.rule, raw)
      return
    }
    const keys = [...new Set(leaves.map((f) => f.keys[depth]!))]
    const record = object(raw, keys)
    for (const k of keys)
      visit(
        record[k],
        leaves.filter((f) => f.keys[depth] === k),
        depth + 1,
      )
  }
  visit(value, fields, 0)
  return row
}

function unpack(c: GraphqlContract, raw: unknown) {
  // Reject partial data, including an otherwise valid response with errors.
  const payload = object(object(raw, ['data']).data, [c.operation])[c.operation]
  if (c.list && (!Array.isArray(payload) || payload.length > 50)) throw badData()
  const values: unknown[] = c.list ? (payload as unknown[]) : [payload]
  const rows = values.map((v) => project(v, c.projection))
  const output: Record<string, string> = {}
  if (c.list) {
    output.count = String(rows.length)
    output.rows = JSON.stringify(rows)
    if (output.rows.length > 4096) throw badData()
  }
  for (const leaf of c.projection) {
    const key = alias(leaf)
    output[key] = rows.length === 1 ? String(rows[0]![key]) : ''
  }
  return output
}

export function describeGraphql(contract: GraphqlContract) {
  const c = graphqlContract.parse(contract)
  return (
    'Run the fixed read-only GraphQL query ' +
    c.operation +
    ' with string inputs. ' +
    (c.list
      ? 'Returns count and JSON rows. Shortcut fields are filled for a single result only.'
      : 'Nested result names are joined with underscores.')
  )
}

export async function runGraphql(
  url: string,
  contract: GraphqlContract,
  input: Record<string, string>,
): Promise<Record<string, string>> {
  const checked = graphqlContract.safeParse(contract)
  if (!checked.success || checked.data.endpoint !== url) throw new Error('GRAPHQL_INVALID_BINDING')
  const c = checked.data
  const body = JSON.stringify({
    operationName,
    query: queryText(c),
    variables: variables(c, input),
  })
  try {
    const response = await fetch(c.endpoint, {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(5000),
      headers: {
        'content-type': 'application/json',
        accept: 'application/graphql-response+json, application/json',
      },
      body,
    })
    if (
      response.status !== 200 ||
      !response.body ||
      !/^application\/(?:graphql-response\+)?json(?:\s*;|$)/i.test(
        response.headers.get('content-type') ?? '',
      )
    ) {
      await response.body?.cancel()
      throw badData()
    }
    const chunks: Uint8Array[] = []
    let bytes = 0
    for await (const chunk of response.body) {
      bytes += chunk.byteLength
      if (bytes > 512 * 1024) throw badData()
      chunks.push(chunk)
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
    return unpack(c, JSON.parse(text))
  } catch {
    throw badData()
  }
}
