import { VERSION } from '../version.js'
import { operatorForLabel } from './agent-keypad.js'
import type { Candidate } from './desktop.js'
import type { DesktopView } from './desktop-host.js'
import { suggestEditor } from './desktop-editor-suggest.js'
import type { Discovery, TaskProposal } from './desktop-task-proposal.js'
import { hash, type DesktopSource } from './local.js'

type Group = Omit<TaskProposal, 'approval'> & { kind: 'keypad' | 'rgb' | 'editor' }
export type OperationProposal = Group & { approval: string }
type Input = Record<string, string>
export type Operation = {
  lesson: Discovery
  description: string
  argumentPattern?: RegExp
  reference: (input: Input) => string | undefined
}

// Calibrate with interchangeable buttons. Their captions only restrict the
// proposal. Matching observed results to probes resolves the actual bindings.
const binary = [
  ['+', 'add', 'Add left and right', (a: number, b: number) => a + b],
  ['-', 'subtract', 'Subtract right from left', (a: number, b: number) => a - b],
  ['*', 'multiply', 'Multiply left by right', (a: number, b: number) => a * b],
  [
    '/',
    'divide',
    'Divide left by right. Requires a nonzero divisor and exact integer quotient',
    (a: number, b: number) => a / b,
  ],
] as const
const channels = ['red', 'green', 'blue']
// The MCP inputs are decimal strings. Encode the actual byte range so that
// callers can reject invalid channels before dispatching a preceding task.
const byte = /^(?:0|[1-9][0-9]?|1[0-9]{2}|2[0-4][0-9]|25[0-5])$/
function rgb(input: Input) {
  if (!channels.every((c) => /^(0|[1-9][0-9]{0,2})$/.test(input[c]!) && Number(input[c]) <= 255))
    return
  return '#' + channels.map((c) => Number(input[c]).toString(16).padStart(2, '0')).join('')
}

function button(c: Candidate) {
  const { kind, label, groups } = c.control
  if (kind !== 'press' || groups?.length) return
  return /^[0-9]$/.test(label) ? label : operatorForLabel(label)
}

function keypad(candidates: Candidate[]): Group | undefined {
  const byKey = new Map<string, Candidate>()
  for (const c of candidates) {
    const key = button(c)
    if (!key) continue
    if (byKey.has(key)) return
    byKey.set(key, c)
  }
  const digits = [...'0123456789']
  const ops = binary.map(([k]) => k).filter((k) => byKey.has(k))
  if (!ops.length || !byKey.has('=') || !digits.every((k) => byKey.has(k))) return
  // Some toolkits expose the entire keypad as toggle buttons. Do not
  // mix a standalone mode switch into an otherwise ordinary keypad.
  const keys = [...digits, ...ops, '=']
  if (new Set(keys.map((k) => byKey.get(k)!.control.role)).size !== 1) return
  const controls = keys.map((k) => {
    const { name, title } = byKey.get(k)!
    return {
      name,
      title,
      reason:
        k === '='
          ? '仅在最后一步读取结果'
          : digits.includes(k)
            ? '输入试算数字'
            : '候选运算键，按实际显示结果识别',
    }
  })
  return { kind: 'keypad', controls, finish: byKey.get('=')!.name }
}

// A goal can authorize one operator without granting all the other keys.
export function keypadPlans(candidates: Candidate[]) {
  const group = keypad(candidates)
  if (!group) return []
  const digits = group.controls.slice(0, 10).map((c) => c.name)
  return binary.flatMap(([symbol, name, label]) => {
    const op = group.controls.slice(10, -1).find((c) => operatorForLabel(c.title) === symbol)
    return op
      ? [{ name: 'desktop_' + name, label, tools: [...digits, op.name, group.finish!] }]
      : []
  })
}

function color(candidates: Candidate[]): Group | undefined {
  const controls: Group['controls'] = []
  for (const channel of channels) {
    const matches = candidates.filter(
      ({ control: c }) =>
        c.kind === 'range' &&
        !c.groups?.length &&
        c.min === 0 &&
        c.max === 255 &&
        c.label.normalize('NFKC').toLowerCase().replace(/:$/, '') === channel,
    )
    if (matches.length !== 1) return
    const { name, title } = matches[0]!
    controls.push({ name, title, reason: '颜色分量，范围为 0 到 255' })
  }
  return { kind: 'rgb', controls }
}

// Keep the examples inside the sealed proposal. Never read them from a
// supplied manifest, a running application or a prior model response.
export function operationTests(group: Group, candidates: Candidate[]): Operation[] {
  if (group.kind === 'editor') return []
  if (group.kind === 'rgb') {
    const row = (red: string, green: string, blue: string) => {
      const input = { red, green, blue }
      return { input, output: rgb(input)! }
    }
    return [
      {
        lesson: {
          name: 'rgb_to_hex',
          discover: true,
          repeat: true,
          training: [row('13', '82', '174'), row('207', '44', '106')],
          heldOut: [row('23', '197', '84')],
        },
        description:
          'Convert red, green and blue byte values (decimal strings 0 to 255) to a hexadecimal color.',
        argumentPattern: byte,
        reference: rgb,
      },
    ]
  }
  return keypadTests(new Set(candidates.map(button)))
}

export function keypadTests(keys?: Set<string | undefined>): Operation[] {
  return binary.flatMap(([key, name, verb, calculate]) => {
    if (keys && !keys.has(key)) return []
    const reference = ({ left, right }: Input) => {
      const answer = calculate(Number(left), Number(right))
      return Number.isSafeInteger(answer) ? String(answer) : undefined
    }
    const row = (left: string, right: string) => {
      const input = { left, right }
      return { input, output: reference(input)! }
    }
    // Together these operands exercise each digit, including zero.
    return [
      {
        lesson: {
          name,
          discover: true as const,
          training: [row('128', '4'), row('90', '5'), row('63', '7')],
          heldOut: [row('48', '6')],
        },
        description: verb + '. Supply two nonnegative integer strings, up to six digits each.',
        reference,
      },
    ]
  })
}

export function proposeOperations(
  { file, digest, linux, image, menus }: DesktopSource,
  windowApproval: string,
  candidates: Candidate[],
  start: DesktopView,
): OperationProposal | null {
  const text = suggestEditor(candidates, start)
  const options = [
    keypad(candidates),
    color(candidates),
    text && { kind: 'editor' as const, controls: text },
  ].filter((g): g is Group => !!g)
  if (options.length !== 1) return null
  const group = options[0]!
  const tests = operationTests(group, candidates).map((t) => t.lesson)
  const approval = hash(
    JSON.stringify({
      engine: VERSION,
      file,
      digest,
      linux,
      image,
      menus,
      windowApproval,
      group,
      tests,
    }),
  )
  return { ...group, approval }
}
