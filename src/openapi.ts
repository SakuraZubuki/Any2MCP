import { z } from 'zod'
import {
  identifier,
  learned,
  localOrigin,
  pathName,
  strings,
  type Capability,
  type Field,
} from './capability.js'

// Require an exact, small subset. E.g. references, auth, styles, bodies,
// patterns, enum constraints and overridden servers must not be silently dropped.
const keyList = z.array(identifier).min(1).max(16)
const stringSchema = z.strictObject({
  type: z.literal('string'),
  minLength: z.number().int().min(0).optional(),
  maxLength: z.number().int().positive().max(4096).optional(),
})
const objectSchema = z.strictObject({
  type: z.literal('object'),
  properties: z.record(identifier, stringSchema),
  required: keyList,
  additionalProperties: z.literal(false),
})
const parameter = z.strictObject({
  in: z.literal('query'),
  name: identifier,
  required: z.literal(true),
  schema: stringSchema,
})
const get = z.strictObject({
  operationId: identifier,
  summary: z.string().optional(),
  description: z.string().optional(),
  parameters: z.array(parameter).min(1).max(16),
  responses: z.strictObject({
    '200': z.strictObject({
      description: z.string(),
      content: z.strictObject({ 'application/json': z.strictObject({ schema: objectSchema }) }),
    }),
  }),
})
const doc = z.strictObject({
  openapi: z.string().regex(/^3\.1\.\d+$/),
  info: z.object({ title: z.string(), version: z.string() }),
  paths: z.record(pathName, z.strictObject({ get })),
})
function asField(name: string, schema: z.infer<typeof stringSchema>): Field {
  return { name, min: schema.minLength ?? 0, max: schema.maxLength ?? 4096 }
}
export function fromOpenAPI(document: unknown, origin: string): Capability[] {
  localOrigin.parse(origin)
  const { paths } = doc.parse(document)
  const seen = new Set<string>()
  const tools = Object.entries(paths).map(([path, { get }]) => {
    if (seen.has(get.operationId)) throw new Error('Duplicate operationId')
    seen.add(get.operationId)
    const inputs = get.parameters.map((p) => asField(p.name, p.schema))
    const schema = get.responses['200'].content['application/json'].schema
    const outputs = Object.entries(schema.properties).map(([name, s]) => asField(name, s))
    if (
      JSON.stringify(schema.required.slice().sort()) !==
      JSON.stringify(outputs.map((f) => f.name).sort())
    )
      throw new Error('All response properties must be required')
    return learned({
      name: get.operationId,
      origin,
      path,
      contract: { provider: 'openapi', inputs, outputs },
    })
  })
  if (!tools.length) throw new Error('Document contains no operations')
  return tools
}

export async function readApi(tool: Capability, args: Record<string, string>) {
  if (tool.contract.provider !== 'openapi') throw new Error('Wrong provider')
  const url = new URL(tool.origin + tool.path)
  url.search = new URLSearchParams(args).toString()
  const r = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    headers: { accept: 'application/json' },
  })
  if (
    r.status !== 200 ||
    !r.headers.get('content-type')?.match(/^application\/json(?:;|$)/i) ||
    !r.body
  ) {
    await r.body?.cancel()
    throw new Error('Unexpected response')
  }
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of r.body) {
    size += chunk.byteLength
    if (size > 512 * 1024) throw new Error('Response exceeds size limit')
    chunks.push(chunk)
  }
  return strings(tool.contract.outputs).parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
}
