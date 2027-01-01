import { lstat, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { digest } from '../generate/project.js'
import { identifier } from '../primitives.js'
import { parseJson } from '../strict-json.js'
import { inputSha256 } from './desktop-params.js'
import { hash, regular, taskOutput, taskString } from './local.js'

type ResultChange = { initial: string; selected: string; tools: string[] }
export type DesktopExample = {
  pin: string
  withPin: string
  mode: 'task' | 'text'
  first: string
  second: string
  firstChange?: ResultChange
  secondChange?: ResultChange
  input: Record<string, string>
  target?: { field: string; args: Record<string, string> }
  handoff: string
  output: string
  digest: string
  traceSha256: string
}

const label = z.string().min(1).max(120)
const field = z.strictObject({
  kind: z.enum(['result', 'multiline']),
  label,
  value: z.string(),
  tool: z.string().optional(),
})
const action = z.strictObject({ kind: z.literal('operation'), label, tool: z.string() })
const view = z.strictObject({
  title: z.string().max(240),
  text: z.literal(''),
  controls: z.tuple([field], action),
})
const result = view.extend({
  text: taskOutput,
  document: z.strictObject({
    uri: z.literal('live://session/export/txt'),
    bytes: z.number().int(),
    sha256: digest,
  }),
})
const trace = z.object({
  states: z.array(digest).min(2).max(25),
  verification: z.enum(['integer', 'rgb', 'repeat']).optional(),
})
// Normalize evidence identically for the recorded session and a fresh replay.
export function traceSha256(first: unknown, second: unknown) {
  const parsed = z.tuple([trace, trace]).safeParse([first, second])
  if (!parsed.success) throw Error('DESKTOP_CHAIN_PROOF')
  return hash(JSON.stringify(parsed.data))
}
const step = z.strictObject({
  tool: z.string(),
  input: z.record(identifier, taskString),
  output: result.extend({
    applied: z.literal(true),
    ...trace.shape,
    changed: z.boolean().optional(),
  }),
})
const session = z.strictObject({
  version: z.literal(1),
  pin: digest,
  withPin: digest,
  model: z.string().max(160).optional(),
  goal: z.string().max(8192).optional(),
  initial: z.strictObject({ first_desktop_read: view, second_desktop_read: view }),
  steps: z.tuple([step, step]),
  final: result,
  other: result,
  answer: z.string(),
  binding: z.strictObject({
    inputSha256: digest,
    handoffSha256: digest,
    target: z.strictObject({ field: identifier, argsSha256: digest }).optional(),
  }),
})

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('DESKTOP_EXAMPLE')
}

// Only the combined client prefixes tools. Each independent desktop_read and
// its accompanying file must agree with the action after undoing that alias.
function operation(
  prefix: 'first_' | 'second_',
  before: z.infer<typeof view>,
  { tool, input, output }: z.infer<typeof step>,
  final: z.infer<typeof result>,
) {
  const [main, ...actions] = final.controls
  const task = main.kind === 'result'
  check(main.value === final.text && main.kind === before.controls[0].kind)
  // Older single-operation editors attach their tool to the multiline field.
  if (main.tool !== undefined) check(!task && !actions.length)
  const tools = final.controls.flatMap((c) => (c.tool === undefined ? [] : [c.tool]))
  check(
    tools.length <= 64 &&
      new Set(tools).size === tools.length &&
      tools.every((t) => /^desktop_[a-z0-9_]{1,55}$/.test(t) && t !== 'desktop_read') &&
      tools.some((t) => prefix + t === tool),
  )
  const controls = final.controls.map((c) => (c.tool ? { ...c, tool: prefix + c.tool } : c))
  const name = tool.slice(prefix.length)
  const initial = before.controls[0].label
  // A task session labels its blank result with the first operation's
  // channel. Keep a transition provisional until both pinned apps are checked.
  const change = initial !== main.label ? { initial, selected: main.label, tools } : undefined
  if (change) check(task && tools.indexOf(name) > 0)
  check(
    same(before.controls, [{ ...controls[0], label: initial, value: '' }, ...controls.slice(1)]),
  )
  const { applied, states, changed, verification, ...observed } = output
  check(same(observed, { ...final, controls }))
  if (task) {
    check(verification && changed === undefined)
    check(Object.keys(input).length >= 1 && Object.keys(input).length <= 3)
  } else {
    check(Object.keys(input).length === 1 && input.value !== undefined)
    check(verification === undefined && changed === (input.value !== final.text))
    check(states.length === 3 || states.length === 4)
    // Filling a blank editor must change the visible document. A subsequent
    // transform can be a fixed point. Keypads, in contrast, can repeat states.
    check(states[0] !== states[1] && (!changed || states[1] !== states.at(-1)))
  }
  return { name, change }
}

export async function exampleReader(dir: string) {
  check(dir.length > 0)
  const path = resolve(dir)
  const root = await realpath(path)
  // macOS exposes its system temporary directories via /var and /tmp.
  check(
    path === root ||
      (process.platform === 'darwin' && /^\/(tmp|var)\//.test(path) && root === '/private' + path),
  )
  async function read(name: string, limit: number) {
    const file = join(root, name)
    const stat = await lstat(file)
    check(stat.isFile() && stat.nlink === 1 && (await realpath(file)) === file)
    const data = await regular(file, limit)
    check((await realpath(file)) === file)
    return data
  }
  return read
}

export async function readDesktopExample(dir: string): Promise<DesktopExample> {
  try {
    const read = await exampleReader(dir)
    async function exported(name: string, state: z.infer<typeof result>) {
      check(same(parseJson(await read(name + '.json', 64 * 1024)), state))
      const bytes = await read(name + '.txt', 16 * 1024)
      check(bytes.equals(Buffer.from(state.text)))
      check(state.document.bytes === bytes.length && state.document.sha256 === hash(bytes))
    }
    const s = session.parse(parseJson(await read('session.json', 256 * 1024)))
    const {
      pin,
      withPin,
      initial,
      steps: [a, b],
      final,
      other,
    } = s
    check(pin !== withPin)
    const first = operation('first_', initial.first_desktop_read, a, final)
    const second = operation('second_', initial.second_desktop_read, b, other)
    const mode: DesktopExample['mode'] = final.controls[0].kind === 'result' ? 'task' : 'text'
    const input = a.input
    const handoff = final.text
    const output = other.text
    check(s.answer === output)
    // pipeEditors commits the original argument order for tasks, raw text for editors.
    check(s.binding.inputSha256 === hash(mode === 'task' ? JSON.stringify(input) : input.value!))
    check(s.binding.handoffSha256 === hash(handoff))
    let target: DesktopExample['target']
    if (other.controls[0].kind === 'result') {
      // Equal values in two fields cannot tell us which one received the result.
      const binding = s.binding.target
      check(binding && Object.hasOwn(b.input, binding.field))
      const { [binding.field]: received, ...args } = b.input
      check(received === handoff && !Object.values(args).includes('$result'))
      check(inputSha256(args) === binding.argsSha256)
      target = { field: binding.field, args }
    } else check(!s.binding.target && b.input.value === handoff)
    await exported('desktop', final)
    await exported('other-desktop', other)
    const data = {
      pin,
      withPin,
      mode,
      first: first.name,
      second: second.name,
      ...(first.change && { firstChange: first.change }),
      ...(second.change && { secondChange: second.change }),
      input,
      handoff,
      output,
      ...(target && { target }),
    }
    const proof = traceSha256(a.output, b.output)
    return { ...data, traceSha256: proof, digest: hash(JSON.stringify({ data, proof })) }
  } catch {
    // Do not expose local paths, raw examples or validation diagnostics.
    throw Error('DESKTOP_EXAMPLE')
  }
}
