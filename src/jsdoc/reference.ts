import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { hash } from './contract.js'
import { snapshot } from './engine.js'
import { parseExampleLine, parseExamples, type Example } from './parse.js'

async function markdown(path: string) {
  try {
    const file = resolve(path)
    if (extname(file) !== '.md') throw new Error()
    const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const before = await fd.stat({ bigint: true })
      if (!before.isFile() || !before.size || before.size > 524288n) throw new Error()
      const data = Buffer.alloc(Number(before.size) + 1)
      const { bytesRead } = await fd.read(data, 0, data.length, 0)
      const after = await fd.stat({ bigint: true })
      if (
        BigInt(bytesRead) !== before.size ||
        before.size !== after.size ||
        before.ctimeNs !== after.ctimeNs
      )
        throw new Error()
      const bytes = data.subarray(0, bytesRead)
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      if (text.includes('\0')) throw new Error()
      return { text, referenceDigest: hash(bytes) }
    } finally {
      await fd.close()
    }
  } catch {
    throw new Error('JSDOC_REFERENCE')
  }
}

type Failure = { line: number; reason: string }

// Top-level four-space/tab code and complete JS fences only. A non-JS fence
// still consumes its full contents so indented lines inside cannot leak in.
function referenceExamples(text: string) {
  const lines = text.split(/\r\n?|[\n\u2028\u2029]/)
  const examples: Example[] = [],
    rejected: Failure[] = []
  let count = 0
  function scan(start: number, end: number) {
    for (let i = start; i < end; i++) {
      const code = lines[i]!.trim()
      if (!code) continue
      const line = i + 1,
        answers: string[] = []
      while (i + 1 < end && /^\/\/\s*(?:=>|===)/.test(lines[i + 1]!.trim()))
        answers.push(lines[++i]!.trim())
      count += 1 + answers.length
      if (count > 4096) throw new Error('JSDOC_LIMIT')
      const result = parseExampleLine(code, line, answers)
      if ('reason' in result) rejected.push(result)
      else examples.push(result)
    }
  }
  const indented = /^(?: {4}| {0,3}\t)/
  for (let i = 0; i < lines.length; i++) {
    const current = lines[i]!
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(current)
    if (fence) {
      const start = i + 1,
        marker = fence[1]!,
        js = /^(js|javascript)$/i.test(fence[2]!.trim())
      let closed = false
      while (++i < lines.length) {
        const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[i]!)?.[1]
        if (closing && closing[0] === marker[0] && closing.length >= marker.length) {
          closed = true
          break
        }
      }
      if (js) {
        if (closed) scan(start, i)
        else rejected.push({ line: start, reason: 'UNCLOSED' })
      }
    } else if (indented.test(current) && (!i || !lines[i - 1]!.trim())) {
      const start = i
      while (i + 1 < lines.length && indented.test(lines[i + 1]!)) i++
      scan(start, i + 1)
    }
  }
  return { examples, rejected }
}

type Evidence = {
  method: string
  sourceLine?: number
  sourceAnswerLine?: number
  referenceLine?: number
  referenceAnswerLine?: number
  args?: Example['args']
  sourceExpected?: Example['expected']
  referenceExpected?: Example['expected']
}

export async function compareJsdoc(file: string, reference: string, show = false) {
  const {
    source,
    grant: { sourceDigest },
  } = await snapshot(file)
  const { text, referenceDigest } = await markdown(reference)
  const left = parseExamples(source),
    right = referenceExamples(text)
  const report = {
    sourceDigest,
    referenceDigest,
    authorization: 'none' as const,
    sourceExamples: left.examples.length,
    referenceExamples: right.examples.length,
    conflicts: [] as Evidence[],
    matches: [] as Evidence[],
    sourceOnly: [] as Evidence[],
    referenceOnly: [] as Evidence[],
    rejected: { source: left.rejected, reference: right.rejected },
  }
  let remaining = 8192,
    bytes = 4 * 1024 * 1024
  function record(target: Evidence[], a?: Example, b?: Example) {
    if (--remaining < 0) throw new Error('JSDOC_LIMIT')
    const item: Evidence = { method: (a ?? b)!.method }
    if (a) {
      item.sourceLine = a.line
      item.sourceAnswerLine = a.answerLine
      if (show === true) item.sourceExpected = a.expected
    }
    if (b) {
      item.referenceLine = b.line
      item.referenceAnswerLine = b.answerLine
      if (show === true) item.referenceExpected = b.expected
    }
    if (show === true) item.args = (a ?? b)!.args
    bytes -= Buffer.byteLength(JSON.stringify(item))
    if (bytes < 0) throw new Error('JSDOC_LIMIT')
    target.push(item)
  }
  // Compare every matching source/reference pair, including duplicates and
  // contradictory rows. A last-write-wins map could conceal a disagreement.
  const key = (row: Example) => JSON.stringify([row.method, row.args])
  const index = new Map<string, Example[]>()
  for (const row of right.examples) {
    const id = key(row)
    if (!index.has(id)) index.set(id, [])
    index.get(id)!.push(row)
  }
  const matched = new Set<Example>()
  for (const a of left.examples) {
    const rows = index.get(key(a))
    if (!rows) record(report.sourceOnly, a)
    else
      for (const b of rows) {
        matched.add(b)
        record(a.expected === b.expected ? report.matches : report.conflicts, a, b)
      }
  }
  for (const row of right.examples)
    if (!matched.has(row)) record(report.referenceOnly, undefined, row)
  return report
}
