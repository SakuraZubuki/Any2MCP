import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

// Group each fictional museum route with its tariff. Revision 1.1.0 also
// computes started half-kilograms with exact integer arithmetic.
const server = new McpServer({ name: 'museum-logistics', version: '1.1.0' })
const annotations = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
  idempotentHint: true,
}
const zone = z.enum(['East', 'West', 'North', 'South'])
const tariffs = [
  { hall: 'H-10', zone: 'East', days: '1', rate: 120n },
  { hall: 'H-20', zone: 'West', days: '2', rate: 180n },
  { hall: 'H-30', zone: 'North', days: '3', rate: 240n },
  { hall: 'H-40', zone: 'South', days: '4', rate: 300n },
]
const response = (structuredContent) => ({
  structuredContent,
  content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
})
server.registerTool(
  'deliveryZone',
  {
    annotations,
    inputSchema: z.strictObject({ hall: z.string().min(4).max(4) }),
    outputSchema: z.strictObject({ zone, days: z.string().min(1).max(1) }),
  },
  ({ hall }) => {
    const item = tariffs.find((t) => t.hall === hall)
    if (!item) throw new Error('Unknown exhibition hall')
    return response({ zone: item.zone, days: item.days })
  },
)
server.registerTool(
  'estimateFreight',
  {
    annotations,
    inputSchema: z.strictObject({ zone, grams: z.string().min(1).max(6) }),
    outputSchema: z.strictObject({ cents: z.string().min(1).max(7) }),
  },
  ({ zone, grams }) => {
    if (!/^[1-9][0-9]{0,5}$/.test(grams)) throw new Error('Expected positive whole grams')
    const units = (BigInt(grams) + 499n) / 500n
    const item = tariffs.find((t) => t.zone === zone)
    return response({ cents: String(units * item.rate) })
  },
)
server.registerTool(
  'legacyLabel',
  {
    inputSchema: z.strictObject({ hall: z.string() }),
    outputSchema: z.strictObject({ label: z.string() }),
  },
  ({ hall }) => response({ label: hall }),
)
await server.connect(new StdioServerTransport())
