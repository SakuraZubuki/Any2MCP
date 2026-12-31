import { z } from 'zod'
import { installation } from '../editor/host.js'
import type { LiveApp, LiveTool } from './types.js'
import { actions, bridgeDigest } from './code-bridge.js'
import { codeHost } from './code-host.js'

const text = z
  .string()
  .max(4096)
  .refine((value) => !/[\0\r]/.test(value) && Buffer.from(value).toString() === value)
const line = z.int().min(1).max(4097)
const selection = { startLine: line, endLine: line }
const snapshot = z
  .strictObject({
    text,
    lineCount: line,
    selection: z.strictObject(selection),
    selectedText: text,
    changed: z.boolean(),
    canUndo: z.boolean(),
  })
  .refine((state) => {
    const lines = state.text.split('\n')
    const { startLine: first, endLine: last } = state.selection
    return (
      lines.length === state.lineCount &&
      first <= last &&
      last <= lines.length &&
      lines.slice(first - 1, last).join('\n') === state.selectedText
    )
  })
const handshake = z.strictObject({
  evidence: z.array(z.enum(['verified', 'missing', 'mismatch'])).length(actions.length),
  undo: z.boolean(),
  initial: snapshot,
})
type State = z.infer<typeof snapshot>
type Instruction =
  | { op: 'read' | 'undo' }
  | { op: 'select'; startLine: number; endLine: number }
  | { op: 'command'; index: number }
  | { op: 'replace'; text: string }

// Check selection boundaries independently of the extension host. Only undo
// can restore a previous selection or touch text outside the current one.
function consistent(before: State, next: State, request: Instruction, undo: boolean) {
  if (next.changed !== (before.text !== next.text) || (!undo && next.canUndo)) return false
  const { startLine: first, endLine: last } = before.selection
  const here = next.selection
  if (request.op === 'undo') return next.changed
  if (request.op === 'select' || request.op === 'read') {
    const expected = request.op === 'select' ? request : before.selection
    return (
      !next.changed &&
      next.canUndo === before.canUndo &&
      here.startLine === expected.startLine &&
      here.endLine === expected.endLine
    )
  }
  const rows = before.text.split('\n')
  const prefix = rows.slice(0, first - 1),
    suffix = rows.slice(last)
  return (
    here.startLine === first &&
    here.endLine === next.lineCount - suffix.length &&
    next.text === [...prefix, next.selectedText, ...suffix].join('\n') &&
    (request.op !== 'replace' || next.selectedText === request.text) &&
    next.canUndo === (undo && (before.canUndo || next.changed))
  )
}

// The same validation applies to direct callers and to the MCP wrapper.
// Only the fixed descriptors can translate an input into an editor action.
export function liveCodeTools(
  raw: unknown,
  initial: string,
  send: (message: Instruction) => Promise<unknown>,
  close: () => Promise<void>,
) {
  const ready = handshake.safeParse(raw)
  if (!ready.success) throw new Error('CODE_RESPONSE')
  const { evidence, undo } = ready.data
  let state = ready.data.initial
  if (state.text !== initial || state.selectedText !== initial || state.changed || state.canUndo)
    throw new Error('CODE_INITIAL')
  const tools: LiveTool[] = []
  let busy = false
  function add(
    name: string,
    description: string,
    inputSchema: LiveTool['inputSchema'],
    command: (input: Record<string, unknown>, state: State) => Instruction,
  ) {
    const schema = z.strictObject(inputSchema)
    tools.push({
      name,
      description,
      inputSchema,
      mutates: name !== 'code_read',
      async run(input) {
        if (busy) throw new Error('CODE_BUSY')
        const params = schema.safeParse(input)
        if (!params.success) throw new Error('CODE_INPUT')
        const request = command(params.data, state)
        busy = true
        try {
          const next = snapshot.safeParse(await send(request))
          if (!next.success || !consistent(state, next.data, request, undo))
            throw new Error('CODE_RESPONSE')
          state = next.data
          return { ...state, selection: { ...state.selection }, lines: state.text.split('\n') }
        } catch (error) {
          await close()
          throw error
        } finally {
          busy = false
        }
      },
    })
  }
  add(
    'code_read',
    'Read the current VS Code scratch document, line count, selection and undo availability. The initial selection covers the whole document. All tools return the updated full text.',
    {},
    () => ({ op: 'read' }),
  )
  add(
    'code_select',
    'Select complete lines in the scratch document by inclusive 1-based startLine and endLine. Outside lines are preserved by subsequent edits.',
    selection,
    ({ startLine, endLine }, s) => {
      const start = line.parse(startLine),
        end = line.parse(endLine)
      if (start > end || end > s.lineCount) throw new Error('CODE_RANGE')
      return { op: 'select', startLine: start, endLine: end }
    },
  )
  add('code_select_all', 'Select all lines, including any new or empty lines.', {}, (_, s) => ({
    op: 'select',
    startLine: 1,
    endLine: s.lineCount,
  }))
  add(
    'code_replace_selection',
    'Replace selected whole lines with literal text in the scratch document. Use LF between lines. Keep the document within 4096 UTF-16 units. The replacement stays selected.',
    { text },
    (args, s) => {
      const value = text.parse(args.text)
      if (s.text.length - s.selectedText.length + value.length > 4096)
        throw new Error('CODE_LENGTH')
      return { op: 'replace', text: value }
    },
  )
  actions.forEach(({ name, description }, index) => {
    if (evidence[index] !== 'verified') return
    add(
      name,
      description +
        ' in the current non-empty line selection using VS Code. The transformed lines stay selected.',
      {},
      (_, s) => {
        if (!s.selectedText.length) throw new Error('CODE_EMPTY_SELECTION')
        return { op: 'command', index }
      },
    )
  })
  if (undo)
    add(
      'code_undo',
      'Undo the latest text edit in this session and restore its previous selection. Only available when canUndo is true.',
      {},
      (_, s) => {
        if (!s.canUndo) throw new Error('CODE_NO_UNDO')
        return { op: 'undo' }
      },
    )
  return {
    tools,
    commands: actions.map(({ command }, index) => ({ command, status: evidence[index] })),
    undo,
  }
}

export async function openCode(initial: string): Promise<LiveApp> {
  if (!text.safeParse(initial).success || !initial.length) throw new Error('CODE_INPUT')
  const app = await installation()
  const host = await codeHost(app)
  try {
    const ready = await host.exchange({ op: 'begin', text: initial, version: app.version })
    const { tools, commands, undo } = liveCodeTools(ready, initial, host.exchange, host.close)
    return {
      identity: {
        version: app.version,
        programDigest: app.programDigest,
        bridgeDigest,
        commands,
        undo,
      },
      tools,
      close: host.close,
    }
  } catch (error) {
    await host.close()
    throw error
  }
}
