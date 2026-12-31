import { localOrigin } from '../primitives.js'
import { parseJson } from '../strict-json.js'
import {
  accepts,
  keyColumn,
  visibleKey,
  pathValue,
  specContract,
  type Projection,
  type SpecContract,
} from './schema.js'

export { specContract, isSpecIdentity, type SpecContract } from './schema.js'
export { importSpec, importSpecLookup } from './compile.js'

const invalid = () => new Error('SPEC_INVALID_INPUT')
const responseError = () => new Error('SPEC_INVALID_RESPONSE')

export function describeSpec(contract: SpecContract) {
  const c = specContract.parse(contract)
  const fields = c.parameters.map(
    ({ name, rule }) =>
      name +
      ' (' +
      rule.type +
      (rule.type === 'integer' ? ' ' + rule.min + '..' + rule.max : '') +
      ')',
  )
  if (c.lookup) {
    const rule = keyColumn(c.projection, c.lookup.key)!.rule
    fields.push('key (' + rule.type + ', local only)')
    return (
      'Read ' +
      c.operation +
      ' using a fixed local GET. Supply strings for ' +
      fields.join(', ') +
      '. Match one record by ' +
      c.lookup.key +
      ' in a response of ' +
      c.lookup.minItems +
      '..' +
      c.lookup.maxItems +
      ' rows. The key is never sent. Nested results are flattened with underscores.'
    )
  }
  return (
    'Read ' +
    c.operation +
    ' using a fixed local GET. Supply strings for ' +
    fields.join(', ') +
    '. Nested results are flattened with underscores.'
  )
}

function endpoint(origin: string, c: SpecContract, input: Record<string, string>) {
  if (
    !localOrigin.safeParse(origin).success ||
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).length !== c.inputs.length
  )
    throw invalid()
  const filter = c.lookup ? input.key : undefined
  if (
    c.lookup &&
    (!Object.hasOwn(input, 'key') ||
      typeof filter !== 'string' ||
      !visibleKey(filter) ||
      !accepts(keyColumn(c.projection, c.lookup.key)!.rule, filter))
  )
    throw invalid()
  const query = new URLSearchParams()
  let path = c.route
  for (const p of c.parameters) {
    const value = input[p.name]
    if (!Object.hasOwn(input, p.name) || typeof value !== 'string' || !accepts(p.rule, value))
      throw invalid()
    if (p.in === 'path') {
      if (!pathValue(value)) throw invalid()
      path = path.replace('{' + p.name + '}', encodeURIComponent(value))
    } else query.append(p.name, value)
  }
  const url = new URL(origin + path)
  if (url.origin !== origin || url.pathname !== path || path.includes('{')) throw invalid()
  url.search = query.toString()
  if (url.href.length > 8192) throw invalid()
  return { url, filter }
}

// Check every object layer, including extra/missing properties, before
// returning any value. JSON numbers are never accepted for a string field.
function project(value: unknown, columns: Projection[]) {
  const output: Record<string, string> = {}
  function visit(raw: unknown, items: Projection[], depth: number) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw responseError()
    const keys = new Set(items.map((item) => item.keys[depth]!))
    if (keys.size !== Object.keys(raw).length) throw responseError()
    for (const key of keys) {
      if (!Object.hasOwn(raw, key)) throw responseError()
      const selected = items.filter((item) => item.keys[depth] === key)
      const first = selected[0]!
      const item = (raw as Record<string, unknown>)[key]
      if (depth + 1 < first.keys.length) visit(item, selected, depth + 1)
      else {
        const expected = first.rule.type === 'integer' ? 'number' : first.rule.type
        if (typeof item !== expected || !accepts(first.rule, String(item))) throw responseError()
        output[first.keys.join('_')] = String(item)
      }
    }
  }
  visit(value, columns, 0)
  return output
}

function lookup(bytes: Buffer, c: SpecContract, key: string) {
  const rows = parseJson(bytes)
  const rule = c.lookup!
  if (!Array.isArray(rows) || rows.length < rule.minItems || rows.length > rule.maxItems)
    throw responseError()
  // JSON.parse can round a fractional token to an integer. Only the
  // canonical safe decimal form is supported in an array binding.
  for (const match of bytes
    .toString('utf8')
    .matchAll(/"(?:\\.|[^"\\])*"|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g)) {
    const n = match[1]
    if (n && (!Number.isSafeInteger(Number(n)) || String(Number(n)) !== n)) throw responseError()
  }
  const seen = new Set<string>()
  let selected: Record<string, string> | undefined
  for (const raw of rows) {
    const row = project(raw, c.projection)
    const value = row[rule.key]!
    const normalized = value.normalize('NFC')
    if (!visibleKey(value) || seen.has(normalized)) throw responseError()
    seen.add(normalized)
    if (value === key) {
      delete row[rule.key]
      selected = row
    }
  }
  if (!selected) throw responseError()
  return selected
}

export async function runSpec(
  origin: string,
  contract: SpecContract,
  input: Record<string, string>,
): Promise<Record<string, string>> {
  const parsed = specContract.safeParse(contract)
  if (!parsed.success) throw new Error('SPEC_INVALID_BINDING')
  const { url, filter } = endpoint(origin, parsed.data, input)
  try {
    const r = await fetch(url, {
      method: 'GET',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: { accept: 'application/json' },
    })
    if (
      r.status !== 200 ||
      (parsed.data.lookup &&
        ['www-authenticate', 'proxy-authenticate', 'set-cookie', 'content-range', 'link'].some(
          (name) => r.headers.has(name),
        )) ||
      !/^application\/json(?:\s*;|$)/i.test(r.headers.get('content-type') ?? '') ||
      !r.body
    ) {
      await r.body?.cancel()
      throw responseError()
    }
    const chunks: Uint8Array[] = []
    let total = 0
    for await (const chunk of r.body) {
      total += chunk.byteLength
      if (total > 512 * 1024) throw responseError()
      chunks.push(chunk)
    }
    const bytes = Buffer.concat(chunks)
    if (parsed.data.lookup) return lookup(bytes, parsed.data, filter!)
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return project(JSON.parse(decoded), parsed.data.projection)
  } catch {
    throw responseError()
  }
}
