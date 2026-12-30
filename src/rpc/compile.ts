import { parseJson } from '../strict-json.js'
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { endpoint, key, methodName, rpcContract, version, type RpcContract } from './binding.js'

const prose = z.string().max(4096).optional()
const metadata = { title: prose, description: prose }
const info = z.strictObject({
  title: z.string().min(1).max(256),
  version: z.string().min(1).max(128),
  description: prose,
})
const definitions = z.record(key, z.unknown())
const root = z.strictObject({
  openrpc: version,
  info,
  methods: z
    .array(z.looseObject({ name: z.string().min(1).max(128) }))
    .min(1)
    .max(256),
  components: z
    .strictObject({ schemas: definitions.optional(), contentDescriptors: definitions.optional() })
    .optional(),
  $schema: prose,
  servers: z
    .array(z.strictObject({ url: z.string(), name: key, summary: prose, description: prose }))
    .max(1)
    .optional(),
})
type Document = z.infer<typeof root>
const method = z.strictObject({
  name: methodName,
  'x-any2mcp-read-only': z.literal(true),
  summary: prose,
  description: prose,
  deprecated: z.literal(false).optional(),
  paramStructure: z.enum(['by-name', 'by-position', 'either']).optional(),
  params: z.array(z.unknown()).min(1).max(16),
  result: z.unknown(),
})
const descriptor = z.strictObject({
  name: key,
  summary: prose,
  description: prose,
  schema: z.unknown(),
  required: z.boolean().optional(),
  deprecated: z.literal(false).optional(),
})
const scalar = z.strictObject({
  ...metadata,
  type: z.literal('string'),
  minLength: z.int().min(0).optional(),
  maxLength: z.int().positive().max(4096).optional(),
  enum: z.array(z.string()).min(1).max(32).optional(),
})
const object = z.strictObject({
  ...metadata,
  type: z.literal('object'),
  additionalProperties: z.literal(false),
  properties: definitions,
  required: z.array(key).min(1).max(16),
})
function read(raw: unknown, url: string) {
  try {
    const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(JSON.stringify(raw))
    if (bytes.length > 1024 * 1024) throw new Error()
    const parsed = parseJson(bytes)
    const text = JSON.stringify(parsed)
    const doc = root.parse(parsed)
    if (
      new Set(doc.methods.map((m) => m.name)).size !== doc.methods.length ||
      doc.servers?.some((s) => s.url !== url)
    )
      throw new Error()
    return { doc, documentDigest: createHash('sha256').update(text).digest('hex') }
  } catch {
    throw new Error('RPC_INVALID_DOCUMENT')
  }
}

function resolve(doc: Document, slot: 'schemas' | 'contentDescriptors', raw: unknown) {
  if (!raw || typeof raw !== 'object' || !Object.hasOwn(raw, '$ref')) return raw
  const ref = z.strictObject({ $ref: z.string() }).parse(raw).$ref
  const prefix = '#/components/' + slot + '/'
  const name = ref.slice(prefix.length)
  const table = doc.components?.[slot]
  if (
    !ref.startsWith(prefix) ||
    !key.safeParse(name).success ||
    !table ||
    !Object.hasOwn(table, name)
  )
    throw new Error()
  return table[name]
}
function field(doc: Document, name: string, raw: unknown, input: boolean) {
  const schema = scalar.parse(resolve(doc, 'schemas', raw))
  return {
    name,
    min: Math.max(input ? 1 : 0, schema.minLength ?? 0),
    max: schema.maxLength ?? (input ? 512 : 4096),
    ...(schema.enum ? { choices: schema.enum } : {}),
  }
}
function compile(doc: Document, index: number, documentDigest: string, url: string) {
  try {
    const m = method.parse(doc.methods[index])
    const inputs = m.params.map((p) => {
      const d = descriptor.parse(resolve(doc, 'contentDescriptors', p))
      if (d.required !== true) throw new Error()
      return field(doc, d.name, d.schema, true)
    })
    const out = descriptor.parse(resolve(doc, 'contentDescriptors', m.result))
    const schema = resolve(doc, 'schemas', out.schema)
    const record = object.safeParse(schema)
    const outputs = record.success
      ? Object.entries(record.data.properties).map(([name, value]) =>
          field(doc, name, value, false),
        )
      : [field(doc, out.name, out.schema, false)]
    if (
      record.success &&
      (outputs.length !== record.data.required.length ||
        outputs.some((f) => !record.data.required.includes(f.name)))
    )
      throw new Error()
    return rpcContract.parse({
      provider: 'rpc',
      operation: m.name,
      endpoint: url,
      source: { version: doc.openrpc, methodIndex: index, documentDigest, readOnly: true },
      paramStructure: m.paramStructure === 'by-position' ? 'by-position' : 'by-name',
      result: record.success ? 'object' : 'string',
      inputs,
      outputs,
    })
  } catch {
    throw new Error('RPC_UNSUPPORTED_METHOD')
  }
}

type Tool = { name: string; origin: string; path: string; contract: RpcContract }
export function importRpc(document: unknown, url: string, methods: string[]) {
  const { origin, path } = endpoint(url)
  if (
    !z.array(methodName).min(1).max(64).safeParse(methods).success ||
    new Set(methods.map((name) => name.toLowerCase())).size !== methods.length
  )
    throw new Error('RPC_INVALID_SELECTION')
  const { doc, documentDigest } = read(document, origin + path)
  if (methods.some((name) => !doc.methods.some((m) => m.name === name)))
    throw new Error('RPC_UNKNOWN_METHOD')
  const tools: Tool[] = []
  const operations = doc.methods.map((m, index) => {
    if (!methods.includes(m.name)) return { methodIndex: index, status: 'skipped' as const }
    const contract = compile(doc, index, documentDigest, origin + path)
    tools.push({ name: contract.operation, origin, path, contract })
    return { methodIndex: index, operation: contract.operation, status: 'accepted' as const }
  })
  const report = {
    summary: { accepted: tools.length, skipped: operations.length - tools.length },
    operations,
  }
  return { tools, report }
}
