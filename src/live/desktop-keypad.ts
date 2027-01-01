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
