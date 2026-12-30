// Fixed subprocess entry. These are the only imports linked into the reviewed
// single-file service. The vm context is not a security sandbox.
import { readFile } from 'node:fs/promises'
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'

const imports = new Map<string, Record<string, unknown>>([
  ['@modelcontextprotocol/sdk/server/mcp.js', { McpServer }],
  ['@modelcontextprotocol/sdk/server/index.js', { Server }],
  ['@modelcontextprotocol/sdk/server/stdio.js', { StdioServerTransport }],
  ['@modelcontextprotocol/sdk/types.js', { CallToolRequestSchema, ListToolsRequestSchema }],
  ['zod', { z }],
])
const context = createContext(Object.create(null), {
  codeGeneration: { strings: false, wasm: false },
})
const entry = new SourceTextModule(await readFile('entry.mjs', 'utf8'), { context })
await entry.link((specifier) => {
  const exposed = imports.get(specifier)
  if (!exposed) throw new Error('PEER_IMPORT')
  return new SyntheticModule(
    Object.keys(exposed),
    function () {
      for (const [name, value] of Object.entries(exposed)) this.setExport(name, value)
    },
    { context },
  )
})
await entry.evaluate({ timeout: 1500 })
