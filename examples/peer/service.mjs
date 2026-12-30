import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'

// Synthetic internal tariffs for a fictional museum. No external data or dependencies.
const server = new McpServer({ name: 'museum-logistics', version: '1.0.0' })
const annotations = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
  idempotentHint: true,
}
const zone = z.enum(['East', 'West', 'North', 'South'])
const routes = new Map([
  ['H-10', { zone: 'East', days: '1' }],
  ['H-20', { zone: 'West', days: '2' }],
  ['H-30', { zone: 'North', days: '3' }],
  ['H-40', { zone: 'South', days: '4' }],
])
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
    if (!routes.has(hall)) throw new Error('Unknown exhibition hall')
    return response(routes.get(hall))
  },
)
const rates = { East: 120, West: 180, North: 240, South: 300 }
server.registerTool(
  'estimateFreight',
  {
    annotations,
    inputSchema: z.strictObject({ zone, grams: z.string().min(1).max(6) }),
    outputSchema: z.strictObject({ cents: z.string().min(1).max(7) }),
  },
  ({ zone, grams }) => {
    if (!/^[1-9][0-9]{0,5}$/.test(grams)) throw new Error('Expected positive whole grams')
    return response({ cents: String(Math.ceil(Number(grams) / 500) * rates[zone]) })
  },
)
// A harmless tool with no effect declarations. Discovery must not expose it.
server.registerTool(
  'legacyLabel',
  {
    inputSchema: z.strictObject({ hall: z.string() }),
    outputSchema: z.strictObject({ label: z.string() }),
  },
  ({ hall }) => response({ label: hall }),
)
await server.connect(new StdioServerTransport())
