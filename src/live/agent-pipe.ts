import { call } from '../client.js'
import type { WorkflowPeer } from '../workflows/index.js'
import { desktopState } from './agent.js'
import { completion, record, type ObjectValue } from './agent-model.js'
import { textInput } from './desktop-text.js'
import { hash } from './local.js'

type Editor = 'first' | 'second'
type Options = {
  goal: string
  model: string
  port: number
  value: string
  onEvent?: (event: unknown) => void
}

// The caller has verified both catalogs against their pins and restricted
// them to learned text services. The model can select names, never payloads.
export async function pipeEditors(
  peer: WorkflowPeer,
  options: Options,
  readBack: (which: Editor) => Promise<ObjectValue>,
) {
  const { tools } = await peer.listTools()
  const initial: Record<string, ObjectValue> = {}
  async function choices(which: Editor) {
    const prefix = which + '_desktop_'
    const view = await call(peer, prefix + 'read', {})
    if (
      !desktopState(view) ||
      view.text !== '' ||
      view.document !== undefined ||
      !Array.isArray(view.controls) ||
      view.controls[0]?.kind !== 'multiline' ||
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
  const plan = await completion(
    options.port,
    options.model,
    [
      {
        role: 'system',
        content:
          'Select exactly one operation for each editor in order. The client supplies the original text and passes the entire first result to the second. Choose stop if either operation is missing or unclear. Return only the two tool names as JSON. Available tools: ' +
          JSON.stringify({ first, second }),
      },
      { role: 'user', content: options.goal },
    ],
    {
      type: 'object',
      properties: { first: field(first), second: field(second) },
      required: ['first', 'second'],
      additionalProperties: false,
    },
  )
  if (
    !record(plan) ||
    Object.keys(plan).length !== 2 ||
    typeof plan.first !== 'string' ||
    typeof plan.second !== 'string' ||
    !first.some((a) => a.name === plan.first) ||
    !second.some((a) => a.name === plan.second)
  )
    throw Error('LIVE_PIPE_PLAN')

  const steps: { tool: string; input: { value: string }; output: ObjectValue }[] = []
  async function apply(which: Editor, tool: string, value: string) {
    const input = { value }
    if (!textInput.safeParse(input).success) throw Error('LIVE_PIPE_INPUT')
    options.onEvent?.({ type: 'call', tool, input })
    const output = await call(peer, tool, input)
    const verified = await readBack(which)
    if (
      output.applied !== true ||
      typeof verified.text !== 'string' ||
      !record(verified.document) ||
      output.text !== verified.text ||
      !record(output.document) ||
      output.document.sha256 !== verified.document.sha256
    )
      throw Error('LIVE_READBACK')
    steps.push({ tool, input, output })
    options.onEvent?.({ type: 'result', tool, output })
    return { ...verified, text: verified.text }
  }
  const final = await apply('first', plan.first, options.value)
  const other = await apply('second', plan.second, final.text)
  return {
    initial,
    steps,
    final,
    other,
    answer: other.text,
    binding: { inputSha256: hash(options.value), handoffSha256: hash(final.text) },
  }
}
