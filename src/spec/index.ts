import { localOrigin } from '../primitives.js'
import { project, lookup, readResponse } from './read.js'
import {
  accepts,
  keyColumn,
  visibleKey,
  pathValue,
  specContract,
  exampleTarget,
  type SpecContract,
} from './schema.js'

export { specContract, isSpecIdentity, type SpecContract } from './schema.js'
export { importSpec, importSpecLookup } from './compile.js'
export { prepareSpecExamples, learnSpecExamples } from './examples.js'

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
  if (c.examples) {
    return (
      'Look up one record by key from the approved local GET ' +
      c.operation +
      '. The key stays local. Return the fields verified by demonstrations and one independent example.'
    )
  }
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
    (c.examples && c.examples.targetDigest !== exampleTarget(origin, c.route)) ||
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

export async function runSpec(
  origin: string,
  contract: SpecContract,
  input: Record<string, string>,
): Promise<Record<string, string>> {
  const parsed = specContract.safeParse(contract)
  if (!parsed.success) throw new Error('SPEC_INVALID_BINDING')
  const { url, filter } = endpoint(origin, parsed.data, input)
  try {
    const bytes = await readResponse(url, !!parsed.data.lookup)
    if (parsed.data.lookup) return lookup(bytes, parsed.data, filter!)
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return project(JSON.parse(decoded), parsed.data.projection)
  } catch {
    throw responseError()
  }
}
