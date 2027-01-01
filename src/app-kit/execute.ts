import { isDeepStrictEqual as same } from 'node:util'
import { join } from 'node:path'
import { mkdir, rmdir } from 'node:fs/promises'
import { z } from 'zod'
import {
  bind,
  check,
  digest,
  inputSchema,
  observation,
  pinSchema,
  requestIdSchema,
  type Adapter,
  type Plan,
  type Call,
} from './contract.js'
import { argumentSchema } from './recording.js'
import { render } from './infer.js'
import { timeOf } from './time.js'
import { applyRecording, prepareAppend, prepareEdit } from './collection.js'
import { existing, load, openService, save, snapshot, type Service } from './workspace.js'

export function businessInput(s: Pick<Service, 'learned'>, plan: Plan) {
  const schema = inputSchema(plan)
  if (!s.learned) return schema
  const declared = argumentSchema(s.learned.record.recipe, s.learned.mapping).shape
  return z.strictObject({
    ...Object.fromEntries(
      Object.entries(plan.bindings).map(([key, alias]) => [alias, declared[key]!]),
    ),
    requestId: schema.shape.requestId,
  })
}
export function editInput(s: Pick<Service, 'learned'>) {
  const r = s.learned?.record.recipe
  check(r?.edit, 'EDIT')
  return z.strictObject({
    recordId: observation.shape.id,
    revision: pinSchema.describe('Use the revision returned by the latest lookup of this record.'),
    value: argumentSchema(r).shape[r.edit.field]!,
    requestId: requestIdSchema,
  })
}
function pending(s: Service, name: string, raw: unknown) {
  if (s.edit?.name === name) {
    const input = editInput(s).parse(raw)
    const { requestId, ...args } = input
    return { pin: s.pin, tool: name, input, action: name, args, requestId }
  }
  const plan = s.plans.find((t) => t.name === name)
  check(plan, 'TOOL')
  const input = businessInput(s, plan).parse(raw)
  const { requestId } = input
  const args = { ...bind(plan.bindings, input), ...plan.fixed }
  const range = s.learned && timeOf(s.learned.record.recipe, args, s.learned.mapping)
  return {
    pin: s.pin,
    tool: name,
    input,
    action: plan.action,
    args,
    requestId,
    ...(range && { range }),
  }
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
  const learned = service.learned
  const change =
    learned && service.edit?.name === tool
      ? await prepareEdit(root, learned, current.args)
      : undefined
  if (learned?.record.recipe.timeWindow?.rejectOverlap && !change)
    await prepareAppend(root, learned, current.args)
  const commands = learned && {
    program: learned.record.binary,
    ...(learned.evidence.timeWindow && { timeWindow: learned.evidence.timeWindow }),
    read: learned.record.recipe.read,
    ...(learned.evidence.scope && { scope: learned.evidence.scope }),
    ...(change
      ? {
          current: change.current,
          write: render(learned.edit!, {
            recordId: current.args.recordId!,
            value: current.args.value!,
          }),
        }
      : { write: render(learned.mapping, current.args) }),
  }
  if (approve) await save(grant(root, request), { request })
  return {
    approved: approve,
    request,
    root,
    adapter: service.adapter,
    app: service.catalog.app,
    ...commands,
    ...current,
  }
}

async function invoke(s: Service, call: Call) {
  if (s.learned) return applyRecording(s.root, s.learned, call.args)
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
    return {
      status: 'approval_required',
      request,
      tool: name,
      action,
      args,
      requestId,
      ...('range' in current && current.range && { range: current.range }),
    }
  check(same({ request }, await load(approval)), 'GRANT')
  // Serialize the read / write / read sequence across clients, even for
  // different request IDs. Never steal a lock from a possibly live writer.
  const lock = join(root, '.writer')
  await mkdir(lock, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'EEXIST') throw Error('APP_KIT_BUSY')
    throw e
  })
  try {
    const change =
      s.learned &&
      (s.edit?.name === name
        ? await prepareEdit(root, s.learned, args)
        : s.learned.record.recipe.timeWindow
          ? await prepareAppend(root, s.learned, args)
          : undefined)
    // Keep the exclusive attempt on any uncertain outcome. Never auto-retry.
    await save(slot, { request })
    try {
      const result = change
        ? await change.apply()
        : await invoke(s, { root, action, args, requestId })
      await save(receipt, { request, id: result.id })
      return { ...result, request }
    } catch {
      throw Error('APP_KIT_OUTCOME_UNKNOWN')
    }
  } finally {
    await rmdir(lock)
  }
}
