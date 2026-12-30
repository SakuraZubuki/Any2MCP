// JSON.parse keeps only the last value of a repeated member. Count actual
// object key tokens as well, ignoring escaped quotes in string literals.
export function parseJson(bytes: Buffer) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  let count = 0
  const value: unknown = JSON.parse(text, (key, item) => {
    if (key === '__proto__' || key === 'prototype' || key === 'constructor')
      throw new Error('INVALID_JSON')
    if (item && typeof item === 'object' && !Array.isArray(item)) count += Object.keys(item).length
    return item
  })
  for (const m of text.matchAll(/"(?:\\.|[^"\\])*"\s*(:)?/g)) if (m[1]) count--
  if (count !== 0) throw new Error('INVALID_JSON')
  return value
}
