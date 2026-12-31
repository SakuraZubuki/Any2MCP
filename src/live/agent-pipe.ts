import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import { isDeepStrictEqual as same } from 'node:util'
import { call } from '../client.js'
import type { WorkflowPeer } from '../workflows/index.js'
import { desktopState } from './agent.js'
import { completion, record, type ObjectValue } from './agent-model.js'
import { textInput } from './desktop-text.js'
import { hash, taskString } from './local.js'

type Editor = 'first' | 'second'
type Options = {
  goal: string
  model: string
  port: number
  onEvent?: (event: unknown) => void
} & ({ value: string; pipeResult?: false } | { pipeResult: true; value?: never })

// The client chooses the data path before making any edits. A task may
// need model-supplied arguments. The handoff is always bound by the client.
export async function pipeEditors(
  peer: WorkflowPeer,
  options: Options,
  readBack: (which: Editor) => Promise<ObjectValue>,
) {
  const { tools, nextCursor } = await peer.listTools()
  const catalog = new Map(tools.map((t) => [t.name, t]))
  if (nextCursor !== undefined || catalog.size !== tools.length) throw Error('LIVE_PIPE_VIEW')
  const initial: Record<string, ObjectValue> = {}
  async function choices(which: Editor) {
    const prefix = which + '_desktop_'
    const view = await call(peer, prefix + 'read', {})
    if (
      !desktopState(view) ||
      view.text !== '' ||
      view.document !== undefined ||
      !Array.isArray(view.controls) ||
      view.controls[0]?.kind !==
        (options.pipeResult && which === 'first' ? 'result' : 'multiline') ||
      view.controls[0]?.value !== ''
    )
      throw Error('LIVE_PIPE_VIEW')
    initial[prefix + 'read'] = view
    const available = new Set(
      view.controls
        .filter((c) => !c.disabled && (c.kind === 'operation' || c.kind === 'multiline'))
        .map((c) => c.tool),
    )
    const actions = tools.filter(
      (t) =>
        t.name.startsWith(prefix) && t.annotations?.readOnlyHint === false && available.has(t.name),
    )
    if (!actions.length) throw Error('LIVE_PIPE_VIEW')
    return actions.map(({ name, description }) => ({ name, description }))
  }
  const first = await choices('first')
  const second = await choices('second')
  const field = (actions: typeof first) => ({
    type: 'string',
    enum: [...actions.map((a) => a.name), 'stop'],
  })
  // A learned desktop task exposes a single required set of scalar
  // inputs, even when several operations share the same keypad.
  let inputShape: ObjectValue | undefined
  if (options.pipeResult) {
    for (const action of first) {
      const schema = catalog.get(action.name)!.inputSchema
      const fields = Object.entries(schema?.properties ?? {})
      const keys = fields.map(([name]) => name).sort()
      if (
        !keys.length ||
        keys.length > 3 ||
        !fields.every(([, value]) => record(value) && value.type === 'string') ||
        !Array.isArray(schema?.required) ||
        !same(keys, [...schema.required].sort())
      )
        throw Error('LIVE_PIPE_VIEW')
      const shape = {
        type: 'object',
        properties: Object.fromEntries(keys.map((k) => [k, { type: 'string' }])),
        required: keys,
        additionalProperties: false,
      }
      if (inputShape && !same(shape, inputShape)) throw Error('LIVE_PIPE_VIEW')
      inputShape = shape
    }
  }
  const plan = await completion(
    options.port,
    options.model,
    [
      {
        role: 'system',
        content:
          (options.pipeResult
            ? 'Choose exactly one task from the first application and the single requested text transformation from the second. Provide the first task arguments as strings in input. The client passes the entire observed result directly to the second operation. Do not calculate it or provide editor text. Choose stop if either choice is unclear. Return first, second and input as JSON. Available tools: '
            : 'Select exactly one operation for each editor in order. The client supplies the original text and passes the entire first result to the second. Choose stop if either operation is missing or unclear. Return only the two tool names as JSON. Available tools: ') +
          JSON.stringify({ first, second }),
      },
      { role: 'user', content: options.goal },
    ],
    {
      type: 'object',
      properties: {
        first: field(first),
        second: field(second),
        ...(inputShape ? { input: inputShape } : {}),
      },
      required: inputShape ? ['first', 'second', 'input'] : ['first', 'second'],
      additionalProperties: false,
    },
  )
  if (
    !record(plan) ||
    Object.keys(plan).length !== (options.pipeResult ? 3 : 2) ||
    typeof plan.first !== 'string' ||
    typeof plan.second !== 'string' ||
    !first.some((a) => a.name === plan.first) ||
    !second.some((a) => a.name === plan.second)
  )
    throw Error('LIVE_PIPE_PLAN')

  let args: ObjectValue
  if (options.pipeResult) {
    const schema = catalog.get(plan.first)!.inputSchema
    const validator = new AjvJsonSchemaValidator()
    const validate = validator.getValidator({
      ...schema,
      additionalProperties: false,
    } as Parameters<typeof validator.getValidator>[0])
    if (
      !record(plan.input) ||
      !Object.values(plan.input).every((value) => taskString.safeParse(value).success) ||
      !validate(plan.input).valid
    )
      throw Error('LIVE_PIPE_PLAN')
    args = plan.input
  } else args = { value: options.value }
  const steps: { tool: string; input: ObjectValue; output: ObjectValue }[] = []
  async function apply(which: Editor, tool: string, input: ObjectValue) {
    if ((which === 'second' || !options.pipeResult) && !textInput.safeParse(input).success)
      throw Error('LIVE_PIPE_INPUT')
    options.onEvent?.({ type: 'call', tool, input })
    const output = await call(peer, tool, input)
    const verified = await readBack(which)
    if (
      output.applied !== true ||
      typeof verified.text !== 'string' ||
      !record(verified.document) ||
      output.text !== verified.text ||
      !record(output.document) ||
      output.document.sha256 !== verified.document.sha256 ||
      hash(verified.text) !== verified.document.sha256
    )
      throw Error('LIVE_READBACK')
    steps.push({ tool, input, output })
    options.onEvent?.({ type: 'result', tool, output })
    return { ...verified, text: verified.text }
  }
  const final = await apply('first', plan.first, args)
  const other = await apply('second', plan.second, { value: final.text })
  return {
    initial,
    steps,
    final,
    other,
    answer: other.text,
    binding: {
      inputSha256: hash(options.pipeResult ? JSON.stringify(args) : options.value),
      handoffSha256: hash(final.text),
    },
  }
}
