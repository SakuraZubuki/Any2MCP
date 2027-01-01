import { isDeepStrictEqual as same } from 'node:util'
import { ensureDesktop as check, type DesktopView } from './desktop-host.js'

// Keep titles and tool names intact for approval. Interpret only a single
// digit or its complete spoken name, never arbitrary digits inside a caption.
const words = 'zero one two three four five six seven eight nine'.split(' ')

export function digitForLabel(label: string): string | undefined {
  if (/^[0-9]$/.test(label)) return label
  const index = words.indexOf(label.toLowerCase())
  return index < 0 ? undefined : String(index)
}

const operators = new Map<string, string>([
  ['+', '+'],
  ['add', '+'],
  ['plus', '+'],
  ['加', '+'],
  ['−', '-'],
  ['-', '-'],
  ['subtract', '-'],
  ['minus', '-'],
  ['减', '-'],
  ['×', '*'],
  ['*', '*'],
  ['multiply', '*'],
  ['乘以', '*'],
  ['乘', '*'],
  ['÷', '/'],
  ['/', '/'],
  ['divide', '/'],
  ['除以', '/'],
  ['=', '='],
  ['equals', '='],
  ['result', '='],
])

export function operatorForLabel(label: string) {
  return operators.get(label.trim().toLowerCase())
}

export function keyForLabel(label: string) {
  return digitForLabel(label) ?? operatorForLabel(label)
}

// A calculator can show both a display and the most recent equation. These
// form one observation only when the complete history agrees with the keys.
// Do not select one of two arbitrary fields that happen to show equal values.
export function equationDisplay(start: DesktopView) {
  const [display] = start.controls.filter((c) => c.kind !== 'press')
  return (
    !start.lines.length &&
    !start.menus &&
    display?.kind === 'multiline' &&
    display.disabled &&
    display.value === '' &&
    start.controls.every((c) => c === display || c.kind === 'press')
  )
}

export function equationResult(start: DesktopView, view: DesktopView, keys?: string) {
  const [expression, equals, answer] = view.lines
  check(
    equationDisplay(start) &&
      view.lines.length === 3 &&
      expression &&
      equals === '=' &&
      answer &&
      /^[0-9]{1,6}[+−×÷*/-][0-9]{1,6}$/.test(expression) &&
      (keys === undefined || expression + equals === keys) &&
      same(view, {
        ...start,
        lines: view.lines,
        controls: start.controls.map((c) => (c.kind === 'multiline' ? { ...c, value: answer } : c)),
      }),
    'TASK_EQUATION',
  )
  return answer
}
