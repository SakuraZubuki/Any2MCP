import { isDeepStrictEqual as same } from 'node:util'
import { join } from 'node:path'
import { z } from 'zod'
import {
  bind,
  check,
  digest,
  inputSchema,
  observation,
  pinSchema,
  type Adapter,
  type Call,
} from './contract.js'
import { existing, load, openService, save, snapshot, type Service } from './workspace.js'

function pending(s: Service, name: string, raw: unknown) {
  const plan = s.plans.find((t) => t.name === name)
  check(plan, 'TOOL')
  const input = inputSchema(plan).parse(raw)
  const { requestId } = input
  const args = bind(plan.bindings, input)
  return { pin: s.pin, tool: name, input, action: plan.action, args, requestId }
}
const proposal = (root: string, request: string) =>
  join(root, 'preview-' + pinSchema.parse(request) + '.json')
const grant = (root: string, request: string) =>
  join(root, 'approved-' + pinSchema.parse(request) + '.json')

// This entry point is only on the owner's CLI. The author and app servers
// cannot issue approvals, change connectors or nominate commands to run.
export async function review(directory: string, request: string, approve: boolean) {
  const { root } = await snapshot(directory)
  const data = await load(proposal(root, request))
  const { pin, tool, input } = z
    .object({ pin: pinSchema, tool: z.string(), input: z.unknown() })
    .parse(data)
  const service = await openService(root, pin)
  const current = pending(service, tool, input)
  check(digest(current) === request && same(current, data), 'PREVIEW')
  if (approve) await save(grant(root, request), { request })
  return {
    approved: approve,
    request,
    root,
    adapter: service.adapter,
    app: service.catalog.app,
    ...current,
  }
}

async function invoke(s: Service, call: Call) {
  // The owner reviews trusted code. Import exactly the bytes sealed in this
  // revision, even if someone replaces the file between check and execution.
  // This is not a sandbox. No code is loaded during discovery or preview.
  const adapter: Adapter = await import(
    'data:text/javascript;base64,' + s.module.toString('base64')
  )
  const read = async () => {
    const result = await adapter.read(structuredClone(call))
    if (result === null) return null
    const observed = observation.parse(result)
    check(same(observed.fields, call.args), 'READBACK')
    return observed.id
  }
  const existingId = await read()
  if (existingId !== null) return { status: 'already_present', id: existingId }
  await adapter.write(structuredClone(call))
  const id = await read()
  check(id !== null, 'READBACK')
  return { status: 'verified', id }
}

export async function execute(s: Service, name: string, raw: unknown) {
  const { root } = s
  const current = pending(s, name, raw)
  const { requestId, action, args } = current
  const request = digest(current)
  const preview = proposal(root, request)
  const approval = grant(root, request)
  const slot = join(root, 'attempt-' + digest(requestId) + '.json')
  const receipt = join(root, 'confirmed-' + digest(requestId) + '.json')
  check((await openService(root, s.pin)).pin === s.pin, 'CHANGED')
  if (await existing(slot)) {
    check(same(await load(slot), { request }), 'REQUEST_CONFLICT')
    check(await existing(receipt), 'OUTCOME_UNKNOWN')
    const prior = z
      .strictObject({ request: pinSchema, id: observation.shape.id })
      .parse(await load(receipt))
    check(prior.request === request, 'OUTCOME_UNKNOWN')
    return { status: 'prior_confirmation', request, id: prior.id }
  }
  if (!(await existing(preview))) await save(preview, current)
  check(same(current, await load(preview)), 'PREVIEW')
  if (!(await existing(approval)))
    return { status: 'approval_required', request, tool: name, action, args, requestId }
  check(same({ request }, await load(approval)), 'GRANT')
  // Exclusive and persistent across server processes. If the write or its
  // independent read fails, leave an unresolved attempt and never auto-retry.
  await save(slot, { request })
  try {
    const result = await invoke(s, { root, action, args, requestId })
    await save(receipt, { request, id: result.id })
    return { ...result, request }
  } catch {
    throw Error('APP_KIT_OUTCOME_UNKNOWN')
  }
}
