import type { z } from 'zod'
export type LiveApp = {
  identity: Record<string, unknown>
  tools: LiveTool[]
  saveData?: () => Promise<boolean>
  screenshot?: () => Promise<Buffer>
  close: () => Promise<void>
}
export type LiveTool = {
  name: string
  description: string
  inputSchema: Record<string, z.ZodType>
  mutates: boolean
  storeHint?: 'create' | 'remove'
  run: (input: Record<string, unknown>) => Promise<Record<string, unknown>>
}
