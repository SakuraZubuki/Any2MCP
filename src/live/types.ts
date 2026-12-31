import type { z } from 'zod'
export type LiveApp = {
  identity: Record<string, unknown>
  tools: LiveTool[]
  screenshot?: () => Promise<Buffer>
  close: () => Promise<void>
}
export type LiveTool = {
  name: string
  description: string
  inputSchema: Record<string, z.ZodType>
  mutates: boolean
  run: (input: Record<string, unknown>) => Promise<Record<string, unknown>>
}
