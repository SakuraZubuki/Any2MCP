import { record, type ObjectValue } from './agent-model.js'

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

// A narrow independent check for an unambiguous literal calculation on a
// numeric keypad. This never creates actions, presses keys or supplies an
// answer. It can veto a malformed input before it is sent to an application.
export function keypadCheck(goal: string, initial: Record<string, ObjectValue>) {
  if (goal.match(/[0-9]+/g)?.length !== 2) return
  const parts =
    /(?<![\d.,+\-−])\b(0|[1-9]\d{0,5})\s*(加|减|乘以?|除以|plus|minus|[+−×*÷/]| - )\s*(0|[1-9]\d{0,5})(?![\d]|[.,]\d)/iu.exec(
      goal,
    )
  if (!parts) return
  const left = parts[1]!,
    right = parts[3]!,
    op = operatorForLabel(parts[2]!)!
  const a = Number(left),
    b = Number(right)
  const reference = op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : a / b
  if (!Number.isSafeInteger(reference)) return

  // Only activate for an initially blank or zero-valued single display.
  // Multi-line panels lack a reliable association between value and key.
  const devices = Object.entries(initial).flatMap(([reader, view]) => {
    if (!/^(?:first_|second_)?desktop_read$/.test(reader) || !Array.isArray(view.controls))
      return []
    if (typeof view.text !== 'string' || !['', '0'].includes(view.text.trim())) return []
    const prefix = reader.slice(0, -4)
    const digits = new Set()
    const keys = new Map<string, string>()
    for (const c of view.controls) {
      if (!record(c) || c.kind !== 'press' || typeof c.label !== 'string') continue
      const digit = /^[0-9]$/.test(c.label)
      if (digit) digits.add(c.label)
      const token = digit ? c.label : operators.get(c.label.toLowerCase())
      if (token && !c.disabled && typeof c.tool === 'string' && c.tool.startsWith(prefix))
        keys.set(c.tool, token)
    }
    const available = new Set(keys.values())
    if (digits.size !== 10 || ![...left, op, ...right, '='].every((k) => available.has(k)))
      return []
    return [{ keys, prefix, reader }]
  })
  if (devices.length !== 1) return
  const { keys, prefix, reader } = devices[0]!
  let entered = '',
    finished = false
  const expression = left + op + right + '='
  return {
    permits(name: string) {
      const token = keys.get(name)
      if (token) return !finished && expression.startsWith(entered + token)
      if (name === reader || !entered || finished) return true
      // Once input has started, do not pass an unchecked intermediate
      // display to another application or continue with an unknown key.
      return !name.startsWith(prefix) && Object.hasOwn(initial, name)
    },
    reader,
    verify(display: ObjectValue) {
      if (
        typeof display.text !== 'string' ||
        display.text.trim().replaceAll('−', '-') !== String(reference)
      )
        throw Error('LIVE_AGENT_RESULT')
      finished = true
    },
    observe(name: string, view: ObjectValue) {
      const key = keys.get(name)
      if (!key) return
      if (view.applied !== true && !(key === op && view.dispatched === true))
        throw Error('LIVE_AGENT_KEYPAD')
      entered += key
      if (key === '=') {
        this.verify(view)
        return true
      }
    },
    pending: () => !!entered && !finished,
  }
}
