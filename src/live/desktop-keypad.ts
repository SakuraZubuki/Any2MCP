import { isDeepStrictEqual as same } from 'node:util'
import { ensureDesktop as check, type DesktopView } from './desktop-host.js'
import { matchesRelation } from './desktop-relation.js'

// Keep titles and tool names intact for approval. Interpret only a single
// digit or its complete spoken name, never arbitrary digits inside a caption.
const words = 'zero one two three four five six seven eight nine'.split(' ')

export function digitForLabel(label: string): string | undefined {
  if (/^[0-9]$/.test(label)) return label
  const index = words.indexOf(label.toLowerCase())
  return index < 0 ? undefined : String(index)
}

const operators = new Map<string, '+' | '-' | '*' | '/' | '='>([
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
  ['∕', '/'],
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
  const [display, other] = start.controls.filter((c) => c.kind !== 'press')
  if (start.menus || other || display?.kind !== 'multiline' || display.value !== '') return false
  const result = start.calculation
  if (!result) return !start.lines.length && display.disabled
  return (
    display.role === 'TEXT' &&
    !display.disabled &&
    display.selected === undefined &&
    same(start.lines, ['RAD']) &&
    result.value === '' &&
    result.path.length > 0 &&
    !start.controls.some((c) => same(c.path, result.path))
  )
}

export function equationResult(start: DesktopView, view: DesktopView, keys?: string) {
  check(equationDisplay(start), 'TASK_EQUATION')
  if (start.calculation) {
    // After Equals, the complete input stays selected. The expression line
    // and key use the division slash, but the editable field uses ASCII '/'.
    const parts = /^([0-9]{1,6}) ([+−×∕]) ([0-9]{1,6})$/.exec(view.lines[0] ?? '')
    const answer = /^= (0|−?[1-9][0-9]{0,11})$/.exec(view.calculation?.value ?? '')?.[1]
    check(parts && answer, 'TASK_EQUATION')
    const left = parts[1]!,
      symbol = parts[2]!,
      right = parts[3]!
    const op = operatorForLabel(symbol)
    const value = left + (symbol === '∕' ? '/' : symbol) + right
    check(
      (keys === undefined || keys === left + symbol + right + '=') &&
        same(view, {
          ...start,
          lines: [parts[0], ...start.lines],
          calculation: { ...start.calculation, value: '= ' + answer },
          controls: start.controls.map((c) =>
            c.kind === 'multiline' ? { ...c, value, selected: value } : c,
          ),
        }) &&
        op &&
        op !== '=' &&
        matchesRelation(
          { op, left: { arg: 'left' }, right: { arg: 'right' } },
          { left, right },
          answer,
        ),
      'TASK_EQUATION',
    )
    return answer
  }
  const [expression, equals, answer] = view.lines
  check(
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
