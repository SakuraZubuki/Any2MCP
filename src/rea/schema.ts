import { z } from 'zod'
import { identifier, pathName } from '../primitives.js'
export const digest = z.string().regex(/^[a-f0-9]{64}$/)
const refId = z.string().regex(/^ev_[a-f0-9]{64}$/)
const opId = z.string().regex(/^api_operation_[a-f0-9]{64}$/)
const opKey = z.string().regex(/^api_operation_key_[a-f0-9]{64}$/)

// This projection deliberately excludes source paths, provider output and arbitrary metadata.
export const reference = z.strictObject({
  evidenceId: refId,
  documentDigest: digest,
  operationId: opId,
  operationKey: opKey,
  pointer: z
    .string()
    .regex(/^\/paths\/(?:~1|[A-Za-z0-9_-])+\/get$/)
    .max(530),
})
export const record = z.object({
  confidence: z.literal('observed'),
  authority: z.literal('shipped-artifact'),
  evidence_format: z.literal(2),
  evidence_id: refId,
  provider: z.object({ id: z.literal('rea-api-contract'), version: z.literal('1') }),
  predicate_type: z.literal('rea.api-contract-inventory'),
  operation: z.literal('inspect_api_contract'),
  subject: z.object({ identity: z.object({ kind: z.literal('file'), sha256: digest }) }),
  normalized_result: z.object({
    format: z.literal('openapi-json'),
    openapi: z.string().regex(/^3\.1\.\d+$/),
    contract_id: z.string().regex(/^api_contract_[a-f0-9]{64}$/),
    artifact: z.object({ bytes: z.int().positive(), sha256: digest }),
    summary: z.object({
      declared: z.int().positive(),
      operation_slots: z.int().positive(),
      unknown: z.literal(0),
      unresolved_path_items: z.literal(0),
      diagnostics: z.literal(0),
    }),
    source_coverage: z.object({
      scope: z.literal('path-operations'),
      status: z.literal('complete-within-scope'),
      paths_state: z.literal('object'),
      path_entries_examined: z.int().positive(),
    }),
    diagnostics: z.array(z.unknown()).max(0),
    path_item_references: z.array(z.unknown()).max(0),
    operations: z
      .array(
        z.object({
          state: z.literal('declared'),
          reason: z.null(),
          method: z.literal('GET'),
          path: pathName,
          declared_id: identifier,
          source_pointer: z.string().max(530),
          operation_id: opId,
          operation_key: opKey,
        }),
      )
      .min(1)
      .max(1024),
  }),
})
export function pointer(path: string) {
  return '/paths/' + path.replaceAll('/', '~1') + '/get'
}
