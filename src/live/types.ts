import type { z } from 'zod'
export type LiveApp = {
  identity: Record<string, unknown>
  tools: LiveTool[]
  saveData?: () => Promise<boolean>
  exports?: Array<{ extension: string; mediaType: string; read: () => Buffer }>
  screenshot?: () => Promise<Buffer>
  close: () => Promise<void>
}
export type LiveTool = {
  name: string
  description: string
  inputSchema: Record<string, z.ZodType>
  mutates: boolean
  direction?: 'increase' | 'decrease'
  storeHint?: 'create' | 'remove'
  run: (input: Record<string, unknown>) => Promise<Record<string, unknown>>
}
