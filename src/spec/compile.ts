import { createHash } from 'node:crypto'
import { z } from 'zod'
import { identifier, localOrigin } from '../primitives.js'
import {
  pointer,
  keyColumn,
  exampleOperations,
  exampleSource,
  maxLookupItems,
  signature,
  type Lookup,
  reserved,
  segments,
  specContract,
  type Scalar,
  type Parameter,
  type Projection,
  type SpecContract,
} from './schema.js'

type Dict = Record<string, unknown>
type Tool = { name: string; origin: string; path: string; contract: SpecContract }
type Decision = {
  method: string
  operation?: string
  status: 'accepted' | 'rejected' | 'skipped'
  reason?: string
}
class Unsupported extends Error {}
function reject(reason: string): never {
  throw new Unsupported(reason)
}
function obj(value: unknown, reason = 'UNSUPPORTED_SCHEMA'): Dict {
  if (!value || typeof value !== 'object' || Array.isArray(value)) reject(reason)
  return value as Dict
}
function expectKeys(d: Dict, keys: string[], reason = 'UNSUPPORTED_SCHEMA') {
  if (Object.keys(d).some((k) => !keys.includes(k))) reject(reason)
}
function name(v: unknown, reason: string) {
  if (typeof v !== 'string' || !identifier.safeParse(v).success) reject(reason)
  if (reserved(v)) reject('SENSITIVE_FIELD')
  return v
}

function resolve(doc: Dict, section: 'schemas' | 'parameters' | 'responses', raw: unknown) {
  let value = obj(raw)
  const seen = new Set<string>()
  while (Object.hasOwn(value, '$ref')) {
    const ref = value.$ref
    if (
      typeof ref !== 'string' ||
      Object.keys(value).length !== 1 ||
      !ref.startsWith('#/components/' + section + '/')
    )
      reject('UNSUPPORTED_REFERENCE')
    const id = ref.slice(('#/components/' + section + '/').length)
    if (!/^[a-zA-Z0-9_.-]{1,120}$/.test(id)) reject('UNSUPPORTED_REFERENCE')
    if (seen.has(id) || seen.size >= 8) reject('REFERENCE_LIMIT')
    seen.add(id)
    const defs = obj(obj(doc.components, 'UNRESOLVED_REFERENCE')[section], 'UNRESOLVED_REFERENCE')
    if (!Object.hasOwn(defs, id)) reject('UNRESOLVED_REFERENCE')
    value = obj(defs[id], 'UNRESOLVED_REFERENCE')
  }
  return value
}

const notes = ['title', 'description', 'example', 'examples']
function bounds(value: unknown, fallback: number) {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) reject('UNSUPPORTED_CONSTRAINT')
  return value
}
function scalar(s: Dict, path = false): Scalar {
  const type = s.type
  const values = s.enum
  if (
    values !== undefined &&
    (!Array.isArray(values) ||
      !values.length ||
      values.length > 32 ||
      values.some((v) => (type === 'integer' ? !Number.isSafeInteger(v) : typeof v !== type)))
  )
    reject('INVALID_ENUM')
  const choices = Array.isArray(values) ? { choices: values.map(String) } : {}
  const common = [...notes, 'type', 'enum']
  if (type === 'string') {
    expectKeys(s, [...common, 'minLength', 'maxLength'], 'UNSUPPORTED_CONSTRAINT')
    const min = bounds(s.minLength, 0),
      max = bounds(s.maxLength, 4096)
    if (min < 0 || max < 1 || min > max || max > 4096) reject('UNSUPPORTED_CONSTRAINT')
    return {
      type,
      min: path ? Math.max(min, 1) : min,
      max: path ? Math.min(max, 128) : max,
      ...choices,
    }
  }
  if (type === 'integer') {
    expectKeys(s, [...common, 'minimum', 'maximum', 'format'], 'UNSUPPORTED_CONSTRAINT')
    if (s.format !== undefined && s.format !== 'int32' && s.format !== 'int64')
      reject('UNSUPPORTED_CONSTRAINT')
    const min = s.format === 'int32' ? -2147483648 : Number.MIN_SAFE_INTEGER
    const max = s.format === 'int32' ? 2147483647 : Number.MAX_SAFE_INTEGER
    return {
      type,
      min: Math.max(min, bounds(s.minimum, min)),
      max: Math.min(max, bounds(s.maximum, max)),
      ...choices,
    }
  }
  if (type === 'boolean') {
    expectKeys(s, common, 'UNSUPPORTED_CONSTRAINT')
    return { type, choices: ['true', 'false'], ...choices }
  }
  reject('UNSUPPORTED_TYPE')
}

function parameters(doc: Dict, path: Dict, get: Dict, localKey: boolean) {
  const list: Parameter[] = []
  for (const parent of [path, get]) {
    if (parent.parameters === undefined) continue
    if (!Array.isArray(parent.parameters) || parent.parameters.length > 16)
      reject('PARAMETER_LIMIT')
    for (const raw of parent.parameters) {
      const p = resolve(doc, 'parameters', raw)
      if (p.in !== 'path' && p.in !== 'query') reject('UNSUPPORTED_PARAMETER_LOCATION')
      if (p.required !== true) reject('OPTIONAL_PARAMETER')
      expectKeys(
        p,
        [
          'name',
          'in',
          'required',
          'schema',
          'description',
          'example',
          'examples',
          'style',
          'explode',
        ],
        'UNSUPPORTED_PARAMETER',
      )
      if (
        (p.style !== undefined && p.style !== (p.in === 'query' ? 'form' : 'simple')) ||
        (p.explode !== undefined && typeof p.explode !== 'boolean')
      )
        reject('UNSUPPORTED_PARAMETER')
      list.push({
        name: name(p.name, 'INVALID_PARAMETER_NAME'),
        in: p.in,
        rule: scalar(resolve(doc, 'schemas', p.schema), p.in === 'path'),
      })
    }
  }
  if (localKey && list.some((p) => p.name.toLowerCase() === 'key'))
    reject('LOOKUP_PARAMETER_COLLISION')
  if (localKey ? list.length > 15 : !list.length || list.length > 16) reject('PARAMETER_LIMIT')
  if (new Set(list.map((p) => p.name)).size !== list.length) reject('DUPLICATE_PARAMETER')
  return list
}

const infer = Symbol('infer-local-key')
type Mode = string | typeof infer
function projection(doc: Dict, get: Dict, lookupKey?: Mode) {
  const responses = obj(get.responses, 'UNSUPPORTED_RESPONSE')
  if (
    lookupKey !== undefined &&
    ['401', '403', '407'].some((code) => Object.hasOwn(responses, code))
  )
    reject('AUTH_REQUIRED')
  if (
    !Object.hasOwn(responses, '200') ||
    Object.keys(responses).some((k) => k !== '200' && !/^[45](?:[0-9]{2}|XX)$/.test(k))
  )
    reject('UNSUPPORTED_STATUS')
  const response = resolve(doc, 'responses', responses['200'])
  expectKeys(response, ['description', 'content'], 'UNSUPPORTED_RESPONSE')
  if (typeof response.description !== 'string') reject('UNSUPPORTED_RESPONSE')
  const content = obj(response.content, 'UNSUPPORTED_MEDIA_TYPE')
  expectKeys(content, ['application/json'], 'UNSUPPORTED_MEDIA_TYPE')
  const media = obj(content['application/json'], 'UNSUPPORTED_MEDIA_TYPE')
  expectKeys(media, ['schema', 'example', 'examples'], 'UNSUPPORTED_RESPONSE')
  const result: Projection[] = []
  let visited = 0
  function visit(raw: unknown, keys: string[]) {
    if (++visited > 80 || keys.length > 6 || result.length >= 16) reject('PROJECTION_LIMIT')
    const s = resolve(doc, 'schemas', raw)
    if (s.type !== 'object') {
      if (!keys.length) reject('EXPECTED_OBJECT_RESPONSE')
      result.push({ keys, rule: scalar(s) })
      return
    }
    expectKeys(s, [...notes, 'type', 'required', 'properties', 'additionalProperties'])
    if (s.additionalProperties !== undefined && s.additionalProperties !== false)
      reject('OPEN_RESPONSE')
    const fields = obj(s.properties)
    const names = Object.keys(fields)
    if (!names.length || names.length > 16) reject('PROJECTION_LIMIT')
    if (
      !Array.isArray(s.required) ||
      s.required.length !== names.length ||
      new Set(s.required).size !== names.length ||
      s.required.some((k) => typeof k !== 'string' || !Object.hasOwn(fields, k))
    )
      reject('OPTIONAL_RESPONSE_FIELD')
    for (const key of names) visit(fields[key], [...keys, name(key, 'INVALID_RESPONSE_FIELD')])
  }
  let range: Omit<Lookup, 'key'> | undefined
  if (lookupKey === undefined) visit(media.schema, [])
  else {
    const array = resolve(doc, 'schemas', media.schema)
    if (array.type !== 'array') reject('EXPECTED_ARRAY_RESPONSE')
    expectKeys(
      array,
      [...notes, 'type', 'items', 'minItems', 'maxItems', 'uniqueItems'],
      'UNSUPPORTED_ARRAY',
    )
    const min = bounds(array.minItems, 0),
      max = bounds(array.maxItems, maxLookupItems)
    if (
      min < 0 ||
      min > max ||
      max < 1 ||
      max > maxLookupItems ||
      (array.uniqueItems !== undefined && typeof array.uniqueItems !== 'boolean')
    )
      reject('UNSUPPORTED_ARRAY')
    visit(array.items, [])
    if (lookupKey !== infer) {
      const field = keyColumn(result, lookupKey)
      if (!field || field.rule.type === 'boolean') reject('INVALID_LOOKUP_KEY')
    }
    if (result.length < 2) reject('NO_LOOKUP_OUTPUT')
    range = { minItems: Math.max(min, 1), maxItems: max }
  }
  const aliases = result.map((p) => p.keys.join('_'))
  if (
    new Set(aliases).size !== aliases.length ||
    aliases.some((a) => !identifier.safeParse(a).success)
  )
    reject('AMBIGUOUS_PROJECTION')
  return { fields: result, range }
}

// A template must not also identify a different route declared in this document.
function overlaps(route: string, other: string) {
  const a = route.split('/'),
    b = other.split('/')
  return (
    a.length === b.length &&
    a.every((part, i) => part === b[i] || part.includes('{') || b[i]!.includes('{'))
  )
}

const methods = ['get', 'post', 'put', 'delete', 'patch', 'head', 'trace', 'options']
function compile(
  doc: Dict,
  paths: Dict,
  route: string,
  item: Dict,
  get: Dict,
  id: string,
  documentDigest: string,
  lookupKey?: Mode,
) {
  const slots = segments(route)
  if (!slots) reject('UNSAFE_ROUTE')
  if (slots.length && Object.keys(paths).some((other) => other !== route && overlaps(route, other)))
    reject('AMBIGUOUS_ROUTE')
  for (const scope of [doc, item, get]) {
    if (scope.servers !== undefined) reject('SERVER_OVERRIDE')
    if (scope.security !== undefined && (!Array.isArray(scope.security) || scope.security.length))
      reject('AUTH_REQUIRED')
  }
  if (get.requestBody !== undefined) reject('REQUEST_BODY')
  if (doc.jsonSchemaDialect !== undefined) reject('UNSUPPORTED_DIALECT')
  expectKeys(item, [...methods, 'summary', 'description', 'parameters'], 'UNSUPPORTED_PATH')
  expectKeys(
    get,
    [
      'summary',
      'description',
      'operationId',
      'tags',
      'parameters',
      'responses',
      'security',
      'deprecated',
    ],
    'UNSUPPORTED_OPERATION',
  )
  if (get.deprecated !== undefined && get.deprecated !== false) reject('DEPRECATED')
  const params = parameters(doc, item, get, lookupKey !== undefined)
  if (
    params.filter((p) => p.in === 'path').length !== slots.length ||
    params.some((p) => (p.in === 'path') !== slots.includes(p.name))
  )
    reject('PATH_PARAMETER_MISMATCH')
  if (lookupKey === infer && params.length) reject('PARAMETER_LIMIT')
  const { fields, range } = projection(doc, get, lookupKey)
  // For demonstrations enumerate only top-level columns declared on an
  // approved no-argument GET. No URL is synthesized from a sample.
  const keys =
    lookupKey === infer
      ? fields
          .filter((p) => p.keys.length === 1 && p.rule.type !== 'boolean')
          .map((p) => p.keys[0]!)
      : [lookupKey]
  const contracts: SpecContract[] = []
  for (const key of keys) {
    const lookup = range && key ? { key, ...range } : undefined
    const io = signature(params, fields, lookup)
    if (!io) continue
    const contract = specContract.safeParse({
      provider: 'spec',
      source: { version: doc.openapi, documentDigest, pointer: pointer(route) },
      operation: id,
      route,
      parameters: params,
      projection: fields,
      ...(lookup ? { lookup } : {}),
      ...io,
    })
    if (!contract.success) reject('UNSUPPORTED_CONSTRAINT')
    contracts.push(contract.data)
  }
  if (!contracts.length) reject('INVALID_LOOKUP_KEY')
  return contracts
}

function digest(document: Dict) {
  let nodes = 0
  function canonical(value: unknown, depth: number): unknown {
    if (depth > 48 || ++nodes > 100000) throw new Error('SPEC_DOCUMENT_LIMIT')
    if (Array.isArray(value)) return value.map((v) => canonical(v, depth + 1))
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([k, v]) => [k, canonical(v, depth + 1)]),
      )
    return value
  }
  const json = JSON.stringify(canonical(document, 0))
  if (Buffer.byteLength(json) > 2 * 1024 * 1024) throw new Error('SPEC_DOCUMENT_LIMIT')
  return createHash('sha256').update(json).digest('hex')
}

export function importSpec(document: unknown, origin: string, operations: string[] = []) {
  return selected(document, origin, operations)
}

export function importSpecLookup(
  document: unknown,
  origin: string,
  operation: string,
  key: string,
) {
  if (!identifier.safeParse(key).success || reserved(key))
    throw new Error('SPEC_INVALID_LOOKUP_KEY')
  return selected(document, origin, [operation], key)
}

function selected(document: unknown, origin: string, operations: string[], lookupKey?: Mode) {
  if (!localOrigin.safeParse(origin).success) throw new Error('SPEC_INVALID_ORIGIN')
  if (
    !z.array(identifier).max(256).safeParse(operations).success ||
    new Set(operations).size !== operations.length
  )
    throw new Error('SPEC_INVALID_SELECTION')
  const doc = obj(document, 'SPEC_INVALID_DOCUMENT'),
    info = obj(doc.info, 'SPEC_INVALID_DOCUMENT'),
    paths = obj(doc.paths, 'SPEC_INVALID_DOCUMENT')
  if (
    typeof doc.openapi !== 'string' ||
    !/^3\.[01]\.\d{1,3}$/.test(doc.openapi) ||
    typeof info.title !== 'string' ||
    typeof info.version !== 'string' ||
    !Object.keys(paths).length ||
    Object.keys(paths).length > 256
  )
    throw new Error('SPEC_INVALID_DOCUMENT')
  const documentDigest = digest(doc)
  const entries = Object.entries(paths).flatMap(([route, raw]) => {
    const item = obj(raw, 'SPEC_INVALID_DOCUMENT')
    const keys = methods.filter((m) => Object.hasOwn(item, m))
    if (!keys.length) keys.push('unknown')
    return keys.map((method) => ({ route, item, method, op: item[method] }))
  })
  const counts = new Map<string, number>()
  for (const { op } of entries) {
    if (
      !op ||
      typeof op !== 'object' ||
      !('operationId' in op) ||
      typeof op.operationId !== 'string'
    )
      continue
    counts.set(op.operationId, (counts.get(op.operationId) ?? 0) + 1)
  }
  if (operations.some((id) => !counts.has(id))) throw new Error('SPEC_UNKNOWN_OPERATION')
  const report = {
    version: doc.openapi,
    summary: { accepted: 0, rejected: 0, skipped: 0 },
    operations: [] as Decision[],
  }
  const tools: Tool[] = []
  for (const { route, item, method, op } of entries) {
    const decision: Decision = { method: method.toUpperCase(), status: 'rejected' }
    report.operations.push(decision)
    try {
      const get = obj(op, 'UNSUPPORTED_OPERATION')
      const id = get.operationId
      if (typeof id === 'string' && identifier.safeParse(id).success && !reserved(id))
        decision.operation = id
      if (operations.length && (typeof id !== 'string' || !operations.includes(id)))
        decision.status = 'skipped'
      else {
        if (method !== 'get') reject('METHOD_NOT_GET')
        const operation = name(id, 'INVALID_OPERATION_ID')
        if (counts.get(operation) !== 1) reject('DUPLICATE_OPERATION_ID')
        const contracts = compile(
          doc,
          paths,
          route,
          item,
          get,
          operation,
          documentDigest,
          lookupKey,
        )
        for (const contract of contracts)
          tools.push({ name: operation, origin, path: '/' + operation, contract })
        decision.status = 'accepted'
      }
    } catch (error) {
      decision.reason = error instanceof Unsupported ? error.message : 'UNSUPPORTED_OPERATION'
    }
    report.summary[decision.status]++
  }
  return { tools, report }
}

// Compile the entire approved list before any service can be contacted.
// Group all possible local keys under the same immutable GET declaration.
export function exampleCandidates(document: unknown, origin: string, approved: string[]) {
  const selectedIds = exampleOperations.safeParse(approved)
  if (!selectedIds.success) throw new Error('SPEC_EXAMPLES_CANDIDATES')
  const candidates = selectedIds.data.sort()
  const { tools } = selected(document, origin, candidates, infer)
  const groups = candidates.map((operation) => {
    const group = tools.filter((t) => t.name === operation).map((t) => t.contract)
    if (!group.length || !exampleSource(group[0]!)) throw new Error('SPEC_EXAMPLES_CANDIDATES')
    return group
  })
  return { candidates, groups }
}
