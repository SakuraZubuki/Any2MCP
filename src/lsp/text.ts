import { z } from 'zod'
import { uri, type Language, type Operation } from './model.js'

const plain = (s: string) =>
  s.length <= 4096 && !/[\x00-\x08\x0b-\x1f\x7f]/.test(s) && Buffer.from(s).toString() === s
const external = /[a-z][a-z0-9+.-]*:\/{1,2}|\b(?:file|data|javascript|https?):|\\\\/i
function jsonText(s: string) {
  if (/[\\$]/.test(s)) return false
  let value: unknown
  try {
    value = JSON.parse(s)
  } catch {
    return false
  }
  let nodes = 0,
    keys = 0
  function visit(item: unknown, depth: number): boolean {
    if (++nodes > 256 || depth > 16) return false
    if (typeof item === 'number') return Number.isFinite(item)
    if (item === null || typeof item !== 'object') return true
    if (!Array.isArray(item)) keys += Object.keys(item).length
    return Object.entries(item).every(
      ([key, v]) => key.trim().length > 0 && key.length <= 120 && visit(v, depth + 1),
    )
  }
  return (
    value !== null &&
    typeof value === 'object' &&
    visit(value, 0) &&
    // No escapes are allowed. Duplicate object keys would disappear during JSON.parse.
    keys === (s.match(/"[^"]*"\s*:/g) ?? []).length
  )
}
function cssText(s: string) {
  // One simple selector per rule, literal property values only.
  const rules = s.trim().split('}')
  if (rules.pop() !== '' || !rules.length || rules.length > 64) return false
  return rules.every((rule) => {
    const [selector, body, ...extra] = rule.split('{')
    if (extra.length || !selector || !body || !/^[.#]?[a-zA-Z][\w-]{0,79}$/.test(selector.trim()))
      return false
    const declarations = body.trim().split(';')
    if (declarations.at(-1) === '') declarations.pop()
    return (
      declarations.length > 0 &&
      declarations.length <= 64 &&
      declarations.every((d) =>
        /^[a-zA-Z][a-zA-Z-]{0,47}\s*:\s*[a-zA-Z0-9#.%+\-][\sa-zA-Z0-9#.%+\-]{0,127}$/.test(
          d.trim(),
        ),
      )
    )
  })
}
const tags = new Set(
  'main section article header footer div span h1 h2 h3 h4 h5 h6 p strong em b i ul ol li table thead tbody tr td th'.split(
    ' ',
  ),
)
function htmlText(s: string) {
  const stack: string[] = []
  let count = 0
  for (const token of s.match(/<[^<>]*>|[^<>]+|[<>]/g) ?? []) {
    if (!/[<>]/.test(token)) {
      if (!stack.length && token.trim()) return false
      continue
    }
    const tag = /^<(\/?)([a-z][a-z0-9]*)>$/.exec(token)
    if (!tag || !tags.has(tag[2]!)) return false
    if (tag[1]) {
      if (stack.pop() !== tag[2]) return false
    } else {
      if (++count > 96 || stack.length >= 16) return false
      stack.push(tag[2]!)
    }
  }
  return count > 0 && stack.length === 0
}
export function checkText(language: Language, text: string) {
  if (!plain(text) || !text.trim() || external.test(text)) return false
  return { json: jsonText, css: cssText, html: htmlText }[language](text)
}

const number = z.int().min(0).max(4096)
const point = z.strictObject({ line: number, character: number })
const range = z.strictObject({ start: point, end: point })
const edits = z.array(z.strictObject({ range, newText: z.string().refine(plain) })).max(512)
const folds = z
  .array(
    z.strictObject({ startLine: number, endLine: number, kind: z.string().max(32).optional() }),
  )
  .max(128)
const base = z.strictObject({
  name: z.string().min(1).max(120).refine(plain),
  kind: z.int().min(1).max(26),
})
const flat = base.extend({
  location: z.strictObject({ uri: z.string(), range }),
  containerName: z.string().max(120).optional(),
})
const nested = base.extend({
  range,
  selectionRange: range,
  children: z.array(z.unknown()).max(128).optional(),
  detail: z.string().max(4096).optional(),
})

function check(ok: boolean): asserts ok {
  if (!ok) throw new Error('LSP_OUTPUT')
}
export function render(language: Language, operation: Operation, text: string, raw: unknown) {
  const lines = text.split('\n')
  const offsets = [0]
  for (const line of lines) offsets.push(offsets.at(-1)! + line.length + 1)
  function offset(p: z.infer<typeof point>) {
    const line = lines[p.line]
    check(
      line !== undefined &&
        p.character <= line.length &&
        !/[\udc00-\udfff]/.test(line.charAt(p.character)),
    )
    return offsets[p.line]! + p.character
  }
  function bounds(r: z.infer<typeof range>) {
    const start = offset(r.start),
      end = offset(r.end)
    check(start <= end)
    return { start, end }
  }
  if (operation === 'format') {
    const parsed = edits.safeParse(raw)
    check(parsed.success)
    const changes = parsed.data
      .map((e) => ({ ...bounds(e.range), value: e.newText }))
      .sort((a, b) => a.start - b.start)
    let pos = 0,
      result = ''
    for (const [index, e] of changes.entries()) {
      check(e.start >= pos && e.start !== changes[index - 1]?.start)
      result += text.slice(pos, e.start) + e.value
      check(result.length <= 4096)
      pos = e.end
    }
    result += text.slice(pos)
    check(checkText(language, result) && result.replace(/\s/g, '') === text.replace(/\s/g, ''))
    if (language === 'json')
      check(JSON.stringify(JSON.parse(text)) === JSON.stringify(JSON.parse(result)))
    return result
  }
  if (operation === 'folds') {
    const parsed = folds.safeParse(raw)
    check(parsed.success)
    const result = JSON.stringify(
      parsed.data.map(({ startLine, endLine }) => {
        check(startLine < endLine && endLine < lines.length)
        return { startLine, endLine }
      }),
    )
    check(result.length <= 4096)
    return result
  }
  const symbols: Array<{ name: string; kind: number; line: number; character: number }> = []
  function visit(raw: unknown, depth: number) {
    check(Array.isArray(raw) && raw.length <= 128 && depth <= 17)
    for (const item of raw) {
      const parsed = (language === 'html' ? flat : nested).safeParse(item)
      check(parsed.success && symbols.length < 128)
      const symbol = parsed.data
      if ('location' in symbol) check(symbol.location.uri === uri(language))
      const r = 'location' in symbol ? symbol.location.range : symbol.range
      const { start, end } = bounds(r)
      if ('selectionRange' in symbol) {
        const selection = bounds(symbol.selectionRange)
        check(selection.start >= start && selection.end <= end)
      }
      symbols.push({ name: symbol.name, kind: symbol.kind, ...r.start })
      if ('children' in symbol && symbol.children) visit(symbol.children, depth + 1)
    }
  }
  visit(raw, 0)
  const result = JSON.stringify(symbols)
  check(result.length <= 4096)
  return result
}
