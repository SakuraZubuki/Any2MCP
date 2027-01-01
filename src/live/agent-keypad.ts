import { record, type ObjectValue } from './agent-model.js'
import { keyForLabel, operatorForLabel } from './desktop-keypad.js'

export { operatorForLabel }

// Some keypads expose a single line of status text and a separate value
// field. Read only its value and require the same label and status
// at both observations. Never use an editable tool to enter an expression.
function displayReader(view: ObjectValue) {
  if (typeof view.text !== 'string') return
  if (['', '0'].includes(view.text.trim())) return (v: ObjectValue) => v.text
  if (/[\p{N}\r\n]/u.test(view.text)) return
  const field = (v: ObjectValue) => {
    if (v.text !== view.text || !Array.isArray(v.controls)) return
    const fields = v.controls.filter((c) => record(c) && c.kind !== 'press')
    const c = fields[0]
    if (fields.length === 1 && record(c) && c.kind === 'text' && !c.disabled) return c
  }
  const start = field(view)
  if (
    !start ||
    typeof start.label !== 'string' ||
    !start.label ||
    (start.value !== '' && start.value !== '0')
  )
    return
  return (v: ObjectValue) => {
    const c = field(v)
    return c && c.label === start.label ? c.value : undefined
  }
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
    const read = displayReader(view)
    if (!read) return []
    const prefix = reader.slice(0, -4)
    const tokens = new Set<string>()
    let conflict = false
    const keys = new Map<string, string>()
    for (const c of view.controls) {
      if (!record(c) || c.kind !== 'press' || typeof c.label !== 'string') continue
      const token = keyForLabel(c.label)
      if (!token) continue
      if (tokens.has(token)) conflict = true
      tokens.add(token)
      if (!c.disabled && typeof c.tool === 'string' && c.tool.startsWith(prefix)) {
        if (keys.has(c.tool)) conflict = true
        keys.set(c.tool, token)
      }
    }
    const available = new Set(keys.values())
    if (
      ![...'0123456789'].every((k) => tokens.has(k)) ||
      ![...left, op, ...right, '='].every((k) => available.has(k))
    )
      return []
    if (conflict) throw Error('LIVE_AGENT_KEYPAD')
    return [{ keys, prefix, reader, read }]
  })
  if (devices.length !== 1) return
  const { keys, prefix, reader, read } = devices[0]!
  let entered = '',
    finished = false
  const expression = left + op + right + '='
  return {
    permits(name: string) {
      const token = keys.get(name)
      if (token) return !finished && expression.startsWith(entered + token)
      if (name === reader) return true
      if (name.startsWith(prefix)) return false
      if (!entered || finished) return true
      // Once input has started, do not pass an unchecked intermediate
      // display to another application or continue with an unknown key.
      return Object.hasOwn(initial, name)
    },
    reader,
    verify(display: ObjectValue) {
      const text = read(display)
      if (typeof text !== 'string' || text.trim().replaceAll('−', '-') !== String(reference))
        throw Error('LIVE_AGENT_RESULT')
      finished = true
      return text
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
