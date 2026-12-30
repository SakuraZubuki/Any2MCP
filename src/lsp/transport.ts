import { z } from 'zod'
import { methods, operations, type Operation } from './model.js'

export interface Session {
  available: Operation[]
  apply(operation: Operation, text: string): Promise<unknown>
}

export function protocol(ok: boolean): asserts ok {
  if (!ok) throw new Error('LSP_PROTOCOL')
}
// Only the exact stdio framing used by the reviewed servers is accepted.
export class Frames {
  private buffer: Buffer = Buffer.alloc(0)
  private size = 0
  private count = 0
  push(data: Buffer) {
    this.size += data.length
    protocol(this.size <= 1024 * 1024)
    this.buffer = Buffer.concat([this.buffer, data])
    const messages: unknown[] = []
    for (;;) {
      const idx = this.buffer.indexOf('\r\n\r\n')
      if (idx < 0) {
        protocol(this.buffer.length <= 128)
        break
      }
      protocol(idx <= 128)
      const matched = /^Content-Length: ([1-9][0-9]{0,5})$/.exec(
        this.buffer.subarray(0, idx).toString('latin1'),
      )
      const n = Number(matched?.[1])
      protocol(n <= 256 * 1024)
      const end = idx + 4 + n
      if (this.buffer.length < end) break
      protocol(++this.count <= 80)
      try {
        const raw = new TextDecoder('utf-8', { fatal: true }).decode(
          this.buffer.subarray(idx + 4, end),
        )
        messages.push(JSON.parse(raw))
      } catch {
        throw new Error('LSP_PROTOCOL')
      }
      this.buffer = this.buffer.subarray(end)
    }
    return messages
  }
  finish() {
    protocol(this.buffer.length === 0)
  }
}

export function capabilities(raw: unknown) {
  const parsed = z
    .object({
      capabilities: z.looseObject({
        positionEncoding: z.literal('utf-16').optional(),
        textDocumentSync: z.literal(2),
      }),
    })
    .safeParse(raw)
  if (!parsed.success) throw new Error('LSP_CAPABILITY')
  return operations.filter((op) => parsed.data.capabilities[methods[op][0]] === true)
}
const answer = z.strictObject({
  jsonrpc: z.literal('2.0'),
  id: z.int().positive(),
  result: z.unknown(),
})
const diagnostics = z.strictObject({
  jsonrpc: z.literal('2.0'),
  method: z.literal('textDocument/publishDiagnostics'),
  params: z.strictObject({
    uri: z.string(),
    diagnostics: z.array(z.unknown()).max(256),
    version: z.int().optional(),
  }),
})
export type Pending = {
  id: number
  resolve: (value: unknown) => void
  reject: (err: Error) => void
}

// Reject unexpected requests and identifiers. Never supply configuration, files or callbacks.
export function receive(raw: unknown, uri: string, pending: Pending | undefined) {
  const note = diagnostics.safeParse(raw)
  if (note.success && note.data.params.uri === uri) return pending
  const reply = answer.safeParse(raw)
  if (!reply.success || !pending || reply.data.id !== pending.id) throw new Error('LSP_PROTOCOL')
  pending.resolve(reply.data.result)
  return undefined
}
