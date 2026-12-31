import { localOrigin } from '../primitives.js'
import { parseJson } from '../strict-json.js'
import {
  accepts,
  visibleKey,
  exampleSource,
  exampleTarget,
  specContract,
  type Projection,
  type SpecContract,
} from './schema.js'

const responseError = () => new Error('SPEC_INVALID_RESPONSE')
type Row = Record<string, string>

export async function readResponse(url: URL, array: boolean, fresh = false) {
  if (!localOrigin.safeParse(url.origin).success || url.username || url.password || url.hash)
    throw responseError()
  const r = await fetch(url, {
    method: 'GET',
    ...(fresh ? { cache: 'no-store' } : {}),
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    headers: { accept: 'application/json' },
  })
  if (
    r.status !== 200 ||
    (array &&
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

  return Buffer.concat(chunks)
}

// Check every object layer, including extra/missing properties, before
// returning any value. JSON numbers are never accepted for a string field.
export function project(value: unknown, columns: Projection[]) {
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

function arrayRows(bytes: Buffer, c: SpecContract) {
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
  return rows.map((raw) => project(raw, c.projection))
}

export function indexRows(rows: Row[], key: string) {
  const seen = new Set<string>()
  const index = new Map<string, Row>()
  for (const row of rows) {
    const value = row[key]!
    const normalized = value.normalize('NFC')
    if (!visibleKey(value) || seen.has(normalized)) return
    seen.add(normalized)
    index.set(value, row)
  }
  return index
}
export function lookup(bytes: Buffer, c: SpecContract, key: string) {
  const column = c.lookup!.key
  const selected = indexRows(arrayRows(bytes, c), column)?.get(key)
  if (!selected) throw responseError()
  if (c.examples)
    return Object.fromEntries(c.examples.bindings.map((b) => [b.alias, selected[b.column]!]))
  delete selected[column]
  return selected
}

// Training reads the fixed route with no request parameters. The same row
// parser is used for inference, the independent holdout, and later calls.
export async function readCandidate(origin: string, contract: SpecContract) {
  const c = specContract.parse(contract)
  if (
    !localOrigin.safeParse(origin).success ||
    !exampleSource(c) ||
    (c.examples && c.examples.targetDigest !== exampleTarget(origin, c.route))
  )
    throw responseError()
  const url = new URL(origin + c.route)
  if (url.origin !== origin || url.pathname !== c.route) throw responseError()
  return arrayRows(await readResponse(url, true, true), c)
}
