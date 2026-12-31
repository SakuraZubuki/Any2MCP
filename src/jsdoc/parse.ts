import { parse, type Comment, type Expression, type SpreadElement, type Token } from 'acorn'
import { identifier } from '../primitives.js'

export type Value = string | number | boolean
export type Example = {
  method: string
  args: Value[]
  expected: Value
  line: number
  answerLine: number
}
type Report = { examples: Example[]; blocks: number; rejected: { line: number; reason: string }[] }

function budget(maxTokens: number, maxDepth: number) {
  let count = 0,
    depth = 0
  return ({ type: { label } }: Token) => {
    if (['(', '[', '{', '${'].includes(label)) depth++
    if ([')', ']', '}'].includes(label)) depth--
    if (++count > maxTokens || depth > maxDepth) throw new RangeError()
  }
}

function documentation(source: string) {
  if (typeof source !== 'string') throw new Error('JSDOC_SOURCE')
  if (source.length > 1_048_576 || Buffer.byteLength(source) > 1_048_576)
    throw new Error('JSDOC_LIMIT')
  const docs: { text: string; line: number }[] = []
  try {
    parse(source, {
      ecmaVersion: 'latest',
      sourceType: 'commonjs',
      allowHashBang: true,
      locations: true,
      onToken: budget(120_000, 96),
      onComment(block, text, _start, _end, loc) {
        if (block && text.startsWith('*') && !text.startsWith('**') && text.includes('@example')) {
          if (docs.length >= 2048) throw new RangeError()
          docs.push({ text, line: loc!.line })
        }
      },
    })
  } catch (error) {
    throw new Error(error instanceof RangeError ? 'JSDOC_LIMIT' : 'JSDOC_SOURCE')
  }
  return docs
}

// Parse complete statements. parseExpressionAt would also accept prefixes of
// compound snippets. The only permitted comment is the trailing answer marker.
class Rejected extends Error {}
function statement(code: string, reason: string) {
  const comments: Comment[] = []
  const program = parse(code, {
    ecmaVersion: 'latest',
    preserveParens: true,
    allowHashBang: false,
    onToken: budget(64, 8),
    onComment: comments,
  })
  const node = program.body[0]
  if (program.body.length !== 1 || node?.type !== 'ExpressionStatement') throw new Rejected(reason)
  const tail = comments[0]
  if (
    tail &&
    (comments.length !== 1 ||
      tail.type !== 'Line' ||
      tail.start < node.end ||
      tail.end !== code.length ||
      !code.startsWith('//', tail.start))
  )
    throw new Rejected(reason)
  return { expression: node.expression, comment: tail && code.slice(tail.start) }
}

function literal(node: Expression | SpreadElement, reason: string): Value {
  if (node.type === 'Literal') {
    const value = node.value
    if (typeof value === 'boolean') return value
    if (typeof value === 'string' && value.length <= 4096) return value
    if (typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0)) return value
  }
  // Acorn represents a signed number as a unary node. Accept just a minus
  // immediately followed by one nonzero, finite numeric literal.
  if (
    node.type === 'UnaryExpression' &&
    node.operator === '-' &&
    node.argument.type === 'Literal' &&
    node.start + 1 === node.argument.start &&
    typeof node.argument.value === 'number' &&
    node.argument.value > 0 &&
    Number.isFinite(node.argument.value)
  )
    return -node.argument.value
  throw new Rejected(reason)
}

const marker = /^\/\/\s*(?:=>|===)\s*/
function example(code: string, line: number, answers: string[]): Example {
  const { expression: call, comment } = statement(code, 'CALL')
  if (
    call.type !== 'CallExpression' ||
    call.optional ||
    call.callee.type !== 'MemberExpression' ||
    call.callee.computed ||
    call.callee.optional ||
    call.callee.object.type !== 'Identifier' ||
    call.callee.property.type !== 'Identifier'
  )
    throw new Rejected('CALL')
  const { object, property } = call.callee
  if (
    !/^[a-zA-Z_$][a-zA-Z0-9_$]{0,62}$/.test(object.name) ||
    code.slice(object.start, object.end) !== object.name ||
    code.slice(property.start, property.end) !== property.name ||
    !identifier.safeParse(property.name).success
  )
    throw new Rejected('METHOD')
  if (!call.arguments.length || call.arguments.length > 3) throw new Rejected('ARITY')
  const args = call.arguments.map((v) => literal(v, 'ARGUMENT'))
  if (answers.length + (comment ? 1 : 0) > 1) throw new Rejected('AMBIGUOUS')
  const answer = comment ?? answers[0]
  if (!answer || !marker.test(answer)) throw new Rejected('MISSING')
  const reply = statement(answer.replace(marker, ''), 'ANSWER')
  if (reply.comment) throw new Rejected('ANSWER')
  return {
    method: property.name,
    args,
    expected: literal(reply.expression, 'ANSWER'),
    line,
    answerLine: comment ? line : line + 1,
  }
}

// Acorn's callbacks are not reentrant. Finish parsing the library before
// parsing individual documentation lines, preserving original line numbers.
export function parseExamples(source: string): Report {
  const report: Report = { examples: [], blocks: 0, rejected: [] }
  let candidates = 0
  for (const doc of documentation(source)) {
    const lines = doc.text
      .split(/\r\n?|[\n\u2028\u2029]/)
      .map((s) => s.trim().replace(/^\*/, '').trimStart())
    let active = false,
      empty = 0
    for (let i = 0; i < lines.length; i++) {
      const line = doc.line + i
      let code = lines[i]!
      if (code.startsWith('@')) {
        if (empty) report.rejected.push({ line: empty, reason: 'EMPTY' })
        empty = 0
        active = /^@example(?:\s|$)/.test(code)
        if (!active) continue
        if (++report.blocks > 2048) throw new Error('JSDOC_LIMIT')
        empty = line
        code = code.slice('@example'.length).trimStart()
      }
      if (!active || !code) continue
      empty = 0
      const answers: string[] = []
      while (i + 1 < lines.length && marker.test(lines[i + 1]!)) answers.push(lines[++i]!)
      candidates += 1 + answers.length
      if (candidates > 4096) throw new Error('JSDOC_LIMIT')
      try {
        if (code.length > 20_480 || answers.some((s) => s.length > 20_480)) throw new RangeError()
        if (marker.test(code)) throw new Rejected('ORPHAN')
        report.examples.push(example(code, line, answers))
      } catch (error) {
        const reason =
          error instanceof Rejected
            ? error.message
            : error instanceof RangeError
              ? 'LIMIT'
              : 'SYNTAX'
        report.rejected.push({ line, reason })
      }
    }
    if (empty) report.rejected.push({ line: empty, reason: 'EMPTY' })
  }
  return report
}

// A Markdown reference supplies an isolated line, never synthetic JS source.
export function parseExampleLine(code: string, line: number, answers: string[]) {
  try {
    if (code.length > 20_480 || answers.some((s) => s.length > 20_480)) throw new RangeError()
    if (marker.test(code)) throw new Rejected('ORPHAN')
    return example(code, line, answers)
  } catch (error) {
    const reason =
      error instanceof Rejected ? error.message : error instanceof RangeError ? 'LIMIT' : 'SYNTAX'
    return { line, reason }
  }
}
