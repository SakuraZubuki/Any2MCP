import { z } from 'zod'
import { digest } from '../generate/project.js'
import { ensureDesktop } from './desktop-host.js'
import { hash } from './local.js'

export const statusProof = z.strictObject({ slot: z.int().min(0).max(4095), pattern: digest })
type StatusProof = z.infer<typeof statusProof>
const statusLines = z.array(z.string().min(1).max(16384)).min(1).max(4)

function inspect(lines: string[]) {
  ensureDesktop(statusLines.safeParse(lines).success, 'DOCUMENT_STATUS')
  const tokens = lines.flatMap((line, row) =>
    Array.from(line.matchAll(/[0-9]+/g), (m) => ({ row, offset: m.index, value: m[0] })),
  )
  return {
    tokens,
    pattern(slot: number, expected: string) {
      const token = tokens[slot]
      ensureDesktop(token?.value === expected, 'DOCUMENT_STATUS')
      const { row, offset } = token
      const line = lines[row]!
      // A pair of strings at the selected row cannot collide with a literal placeholder.
      const rest = [line.slice(0, offset), line.slice(offset + expected.length)]
      return hash(JSON.stringify(lines.map((s, i) => (i === row ? rest : s))))
    },
  }
}

export function learnDocumentStatus(one: string[], two: string[]): StatusProof {
  const first = inspect(one)
  const second = inspect(two)
  const slot = first.tokens.findIndex((token, i) => token.value !== second.tokens[i]?.value)
  ensureDesktop(slot >= 0 && slot <= 4095, 'DOCUMENT_STATUS')
  const pattern = first.pattern(slot, '1')
  ensureDesktop(second.pattern(slot, '2') === pattern, 'DOCUMENT_STATUS')
  return { slot, pattern }
}

export function verifyDocumentStatus(proof: StatusProof, lines: string[], value: string): void {
  ensureDesktop(
    statusProof.safeParse(proof).success && typeof value === 'string',
    'DOCUMENT_STATUS',
  )
  const count = String(value.split('\n').length)
  ensureDesktop(inspect(lines).pattern(proof.slot, count) === proof.pattern, 'DOCUMENT_STATUS')
}
