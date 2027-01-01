import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import { isDeepStrictEqual as same } from 'node:util'
import { call } from '../client.js'
import { identifier } from '../primitives.js'
import type { WorkflowPeer } from '../workflows/index.js'
import { namedIntegers } from './agent-fields.js'
import { desktopState } from './agent.js'
import { completion, record, type ObjectValue } from './agent-model.js'
import { inputSha256 } from './desktop-params.js'
import { textInput } from './desktop-text.js'
import { hash, taskString } from './local.js'

type Editor = 'first' | 'second'
type Options = {
  goal: string
  model: string
  port: number
  targetTask?: boolean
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
  const task = (which: Editor) => (which === 'first' ? options.pipeResult : options.targetTask)
  async function choices(which: Editor) {
    const prefix = which + '_desktop_'
    const view = await call(peer, prefix + 'read', {})
    if (
      !desktopState(view) ||
      view.text !== '' ||
      view.document !== undefined ||
      !Array.isArray(view.controls) ||
      view.controls[0]?.kind !== (task(which) ? 'result' : 'multiline') ||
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
  let first = await choices('first')
  let second = await choices('second')

  // Validate every offered operation, including alternatives the model
  // may never choose. A text editor accepts only the client-bound value.
  // Pin explicit source parameters in both the grammar and the preflight
  // validator. Never substitute a number for a destination's handoff.
  const sourceFields = new Map<string, Record<string, { enum: string[] }>>()
  function shape(name: string) {
    const schema = catalog.get(name)!.inputSchema
    const fields = Object.entries(schema?.properties ?? {})
    const keys = fields.map(([key]) => key).sort()
    if (
      schema?.type !== 'object' ||
      !record(schema.properties) ||
      !keys.length ||
      keys.length > 3 ||
      !fields.every(
        ([key, value]) =>
          identifier.safeParse(key).success && record(value) && value.type === 'string',
      ) ||
      !Array.isArray(schema.required) ||
      !same(keys, [...schema.required].sort()) ||
      (!task(name.startsWith('first_') ? 'first' : 'second') && !same(keys, ['value']))
    )
      throw Error('LIVE_PIPE_VIEW')
    const pinned =
      options.pipeResult && name.startsWith('first_')
        ? namedIntegers(options.goal, name, schema)
        : undefined
    if (pinned) sourceFields.set(name, pinned)
    return {
      type: 'object',
      properties: Object.fromEntries(
        keys.map((k) => [k, pinned ? { enum: pinned[k]!.enum } : { type: 'string' }]),
      ),
      required: keys,
      additionalProperties: false,
    }
  }
  const shapes = new Map([...first, ...second].map(({ name }) => [name, shape(name)]))
  const inputOf = (action: (typeof first)[number]) => shapes.get(action.name)!
  const split = [first, second].some((actions) =>
    actions.some((action) => !same(inputOf(action), inputOf(actions[0]!))),
  )

  async function request(prompt: string, argumentsSchema?: ObjectValue) {
    const selecting = argumentsSchema === undefined
    const locked = split && !selecting
    const field = (actions: typeof first) => ({
      type: 'string',
      enum: [...actions.map((a) => a.name), ...(locked ? [] : ['stop'])],
    })
    const properties = { first: field(first), second: field(second), ...argumentsSchema }
    const describe = (actions: typeof first) =>
      selecting ? actions.map((a) => ({ ...a, required: inputOf(a).required })) : actions
    const reply = await completion(
      options.port,
      options.model,
      [
        {
          role: 'system',
          content: prompt + JSON.stringify({ first: describe(first), second: describe(second) }),
        },
        { role: 'user', content: options.goal },
      ],
      {
        type: 'object',
        properties,
        required: Object.keys(properties),
        additionalProperties: false,
      },
    )
    if (
      !record(reply) ||
      !same(Object.keys(reply).sort(), Object.keys(properties).sort()) ||
      typeof reply.first !== 'string' ||
      typeof reply.second !== 'string' ||
      !first.some((a) => a.name === reply.first) ||
      !second.some((a) => a.name === reply.second)
    )
      throw Error('LIVE_PIPE_PLAN')
    return reply as ObjectValue & { first: string; second: string }
  }

  // A common shape still needs just one request. Otherwise select names
  // before exposing a grammar for the selected pair's arguments.
  if (split) {
    const selected = await request(
      'Choose exactly one tool per application in order. Identify the requested final output first. Tools with identical inputs may read different outputs. Match the second tool to that output, then select the first tool to supply one of its inputs verbatim. Return only first and second tool names, without arguments. Choose stop if unclear. Available tools: ',
    )
    first = first.filter((a) => a.name === selected.first)
    second = second.filter((a) => a.name === selected.second)
  }
  const inputShape = options.pipeResult ? inputOf(first[0]!) : undefined
  const secondShape = options.targetTask ? inputOf(second[0]!) : undefined
  const fixed = split ? 'Keep the fixed first and second tool names.' : undefined
  const prompt = secondShape
    ? 'Choose one tool per application, in order. Return JSON with first, second, ' +
      (inputShape
        ? 'input and secondInput. Set input to the first task arguments as strings: ' +
          inputShape.required.join(', ') +
          '. '
        : 'and secondInput. The client supplies the first editor text. ') +
      'Set secondInput to an object with these exact keys: ' +
      secondShape.required.join(', ') +
      '. Use the literal string "$result" for exactly ONE field of secondInput. The client fills it with the first result. Do not calculate that result. Use strings from the goal for all other fields. ' +
      (fixed ?? 'Choose stop if unclear.') +
      ' Available tools: '
    : options.pipeResult
      ? 'Choose exactly one task from the first application and the single requested text transformation from the second. Provide the first task arguments as strings in input. The client passes the entire observed result directly to the second operation. Do not calculate it or provide editor text. ' +
        (fixed ?? 'Choose stop if either choice is unclear.') +
        ' Return first, second and input as JSON. Available tools: '
      : 'Select exactly one operation for each editor in order. The client supplies the original text and passes the entire first result to the second. Choose stop if either operation is missing or unclear. Return only the two tool names as JSON. Available tools: '
  const plan = await request(prompt, {
    ...(inputShape ? { input: inputShape } : {}),
    ...(secondShape ? { secondInput: secondShape } : {}),
  })

  // During planning only the bound field may bypass its domain. Check all
  // other fields before either write, then recheck the complete bound input.
  function validateTask(name: string, args: unknown, error: string, marker?: string) {
    const schema = catalog.get(name)!.inputSchema
    if (
      !record(args) ||
      !same(Object.keys(args).sort(), Object.keys(schema.properties!).sort()) ||
      !Object.values(args).every((value) => taskString.safeParse(value).success)
    )
      throw Error(error)
    const validator = new AjvJsonSchemaValidator()
    const validate = validator.getValidator({
      ...schema,
      ...(sourceFields.has(name) ? { properties: sourceFields.get(name) } : {}),
      ...(marker ? { properties: { ...schema.properties, [marker]: { const: '$result' } } } : {}),
      additionalProperties: false,
    } as Parameters<typeof validator.getValidator>[0])
    if (!validate(args).valid) throw Error(error)
    return args as Record<string, string>
  }
  const args = options.pipeResult
    ? validateTask(plan.first, plan.input, 'LIVE_PIPE_PLAN')
    : { value: options.value }
  if (options.pipeResult && Object.values(args).includes('$result')) throw Error('LIVE_PIPE_PLAN')
  let target: { field: string; argsSha256: string } | undefined
  let remaining: Record<string, string> = {}
  if (secondShape) {
    if (!record(plan.secondInput)) throw Error('LIVE_PIPE_PLAN')
    const markers = Object.entries(plan.secondInput).filter(([, v]) => v === '$result')
    if (markers.length !== 1) throw Error('LIVE_PIPE_PLAN')
    const [field] = markers[0]!
    const checked = validateTask(plan.second, plan.secondInput, 'LIVE_PIPE_PLAN', field)
    remaining = Object.fromEntries(Object.entries(checked).filter(([key]) => key !== field))
    target = { field, argsSha256: inputSha256(remaining) }
  }
  const steps: { tool: string; input: ObjectValue; output: ObjectValue }[] = []
  async function apply(which: Editor, tool: string, input: ObjectValue) {
    if (!task(which) && !textInput.safeParse(input).success) throw Error('LIVE_PIPE_INPUT')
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
  const secondArgs = target
    ? validateTask(plan.second, { ...remaining, [target.field]: final.text }, 'LIVE_PIPE_INPUT')
    : { value: final.text }
  const other = await apply('second', plan.second, secondArgs)
  return {
    initial,
    steps,
    final,
    other,
    answer: other.text,
    binding: {
      inputSha256: hash(options.pipeResult ? JSON.stringify(args) : options.value),
      handoffSha256: hash(final.text),
      ...(target ? { target } : {}),
    },
  }
}
