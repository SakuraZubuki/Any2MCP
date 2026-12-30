import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { call } from '../client.js'
import { identifier, label } from '../primitives.js'
import { checkValues, shape, type Shape } from '../workflows/contracts.js'

// Check raw keys before z.record strips "__proto__" from a parsed JSON object.
const values = z.preprocess(
  (value) =>
    value && typeof value === 'object' && Object.hasOwn(value, '__proto__') ? null : value,
  z
    .record(identifier, z.union([z.string().max(65536), z.number(), z.boolean()]))
    .refine((record) => Object.keys(record).length <= 64),
)
const sample = z.strictObject({
  name: label,
  tool: identifier,
  input: values,
  expected: values.refine((record) => Object.keys(record).length > 0),
})
const definition = z.strictObject({
  version: z.literal(1),
  cases: z
    .array(sample)
    .min(1)
    .max(128)
    .refine((items) => new Set(items.map((item) => item.name)).size === items.length),
})

type Status =
  | 'invalid-suite'
  | 'catalog-unavailable'
  | 'preflight-failed'
  | 'catalog-changed'
  | 'passed'
  | 'failed'
type CaseStatus =
  | 'skipped'
  | 'unavailable'
  | 'not-read-only'
  | 'unsupported-schema'
  | 'invalid-input'
  | 'invalid-expected'
  | 'catalog-changed'
  | 'call-failed'
  | 'invalid-output'
  | 'mismatch'
  | 'passed'
export interface Result {
  index: number
  status: CaseStatus
  fields: string[]
}

function report(status: Status, cases: Result[] = []) {
  const total = cases.length
  const passed = cases.filter((row) => row.status === 'passed').length
  const skipped = cases.filter((row) => row.status === 'skipped').length
  const executed = cases.filter((row) =>
    ['passed', 'mismatch', 'call-failed', 'invalid-output'].includes(row.status),
  ).length
  return {
    ok: status === 'passed',
    status,
    summary: { total, executed, passed, failed: total - passed - skipped, skipped },
    cases,
  }
}

async function catalog(client: Client) {
  const tools = new Map<string, Tool>()
  const seen = new Set<string>()
  let cursor: string | undefined
  do {
    const page = await client.listTools(cursor === undefined ? undefined : { cursor })
    for (const tool of page.tools) {
      if (tools.has(tool.name) || tools.size >= 2048) return
      tools.set(tool.name, tool)
    }
    cursor = page.nextCursor
    if (cursor !== undefined) {
      if (seen.has(cursor) || seen.size >= 63) return
      seen.add(cursor)
    }
  } while (cursor !== undefined)
  return tools
}

function preflight(tool: Tool | undefined, item: z.infer<typeof sample>): CaseStatus | Shape {
  if (!tool) return 'unavailable'
  if (tool.annotations?.readOnlyHint !== true || tool.annotations.destructiveHint === true)
    return 'not-read-only'
  try {
    const input = shape(tool.inputSchema, 'input')
    const output = shape(tool.outputSchema, 'output')
    if (!checkValues(input, item.input)) return 'invalid-input'
    if (!checkValues(output, item.expected)) return 'invalid-expected'
    return output
  } catch {
    return 'unsupported-schema'
  }
}

/** Run only explicit fixtures, never infer a write grant from the transport policy. */
export async function verifySuite(
  client: Client,
  suite: unknown,
  onCase?: (index: number) => void,
) {
  const parsed = definition.safeParse(suite)
  if (!parsed.success) return report('invalid-suite')
  const items = parsed.data.cases
  const rows: Result[] = items.map((_, index) => ({
    index: index + 1,
    status: 'skipped',
    fields: [],
  }))
  const initial = await catalog(client).catch(() => undefined)
  if (!initial) return report('catalog-unavailable', rows)

  // Validate the entire batch before the first tools/call, including every expected result.
  const outputs = new Map<string, Shape>()
  for (const [i, item] of items.entries()) {
    const result = preflight(initial.get(item.tool), item)
    if (typeof result === 'string') rows[i]!.status = result
    else outputs.set(item.tool, result)
  }
  if (rows.some((row) => row.status !== 'skipped')) return report('preflight-failed', rows)

  for (const [i, item] of items.entries()) {
    const row = rows[i]!
    const current = await catalog(client).catch(() => undefined)
    if (!current) return report('catalog-unavailable', rows)
    if (!isDeepStrictEqual(initial.get(item.tool), current.get(item.tool))) {
      row.status = 'catalog-changed'
      return report('catalog-changed', rows)
    }
    try {
      onCase?.(row.index)
      const actual = await call(client, item.tool, item.input)
      const output = outputs.get(item.tool)!
      if (!checkValues(output, actual)) {
        row.status = 'invalid-output'
        continue
      }
      // Report only schema-declared keys. Never copy names, values or service errors.
      row.fields = Object.keys(output.properties)
        .filter((key) => actual[key] !== item.expected[key])
        .sort()
      row.status = row.fields.length ? 'mismatch' : 'passed'
    } catch {
      row.status = 'call-failed'
    }
  }
  return report(rows.every((row) => row.status === 'passed') ? 'passed' : 'failed', rows)
}
