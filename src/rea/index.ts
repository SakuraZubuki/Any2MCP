import { createHash } from 'node:crypto'
import { z } from 'zod'
import { learned } from '../capability.js'
import { fromOpenAPI } from '../openapi.js'
import { pointer, record } from './schema.js'

// REA supplies declaration evidence. Only the user's independent spec can define parameters,
// and only an explicit origin grant can authorize execution.
export function fromRea(evidence: unknown, source: Uint8Array, origin: string) {
  const wrapper = z.object({ structuredContent: z.unknown() }).safeParse(evidence)
  const parsed = record.safeParse(
    wrapper.success && wrapper.data.structuredContent !== undefined
      ? wrapper.data.structuredContent
      : evidence,
  )
  if (!parsed.success)
    throw new Error(
      'REA_RECORD_UNSUPPORTED: expected complete inspect_api_contract Evidence v2 for OpenAPI JSON GET operations.',
    )
  const { evidence_id, subject, normalized_result: r } = parsed.data
  const hash = createHash('sha256').update(source).digest('hex')
  if (
    subject.identity.sha256 !== hash ||
    r.artifact.sha256 !== hash ||
    r.artifact.bytes !== source.byteLength ||
    r.contract_id !== 'api_contract_' + hash
  )
    throw new Error('REA_DOCUMENT_MISMATCH: provide the exact original specification bytes.')
  const document = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(source))
  const tools = fromOpenAPI(document, origin)
  const n = tools.length
  if (
    r.openapi !== document.openapi ||
    r.summary.declared !== n ||
    r.summary.operation_slots !== n ||
    r.source_coverage.path_entries_examined !== n ||
    r.operations.length !== n ||
    new Set(r.operations.map((o) => o.operation_id)).size !== n ||
    new Set(r.operations.map((o) => o.operation_key)).size !== n
  )
    throw new Error('REA_COVERAGE_MISMATCH: expected a complete one-to-one inventory.')
  const byName = new Map(r.operations.map((o) => [o.declared_id, o]))
  return tools.map(({ name, path, contract }) => {
    const op = byName.get(name)
    if (
      contract.provider !== 'openapi' ||
      !op ||
      op.path !== path ||
      op.source_pointer !== pointer(path)
    )
      throw new Error(
        'REA_OPERATION_MISMATCH: declaration names, paths or source pointers disagree.',
      )
    return learned({
      name,
      path,
      origin,
      contract: {
        ...contract,
        rea: {
          evidenceId: evidence_id,
          documentDigest: hash,
          operationId: op.operation_id,
          operationKey: op.operation_key,
          pointer: op.source_pointer,
        },
      },
    })
  })
}
