import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { loadLive, withLive, type Grant } from './index.js'

type Selection = Grant & { pin: string; with?: string; withPin?: string; confirmShare?: boolean }
type Window = { client: Client; code: boolean }
type Peer = Pick<Client, 'listTools' | 'callTool'>

// Keep each MCP process and its state separate. Only the model sees both
// catalogs. It must decide which result to pass to which application.
async function combine(first: Client, second: Client): Promise<Peer> {
  const registry = new Map<string, Client>()
  const tools: Awaited<ReturnType<Client['listTools']>>['tools'] = []
  for (const c of [first, second]) {
    const page = await c.listTools()
    if (page.nextCursor !== undefined) throw new Error('LIVE_CATALOG')
    for (const t of page.tools) {
      if (registry.has(t.name)) throw new Error('LIVE_DUPLICATE_TOOL')
      registry.set(t.name, c)
      tools.push(t)
    }
  }
  return {
    listTools: async () => ({ tools }),
    callTool: async (params, schema, options) => {
      const client = registry.get(params.name)
      if (!client) throw new Error('LIVE_SCOPE')
      return client.callTool(params, schema, options)
    },
  }
}

export async function connected<T>(
  bundle: string,
  o: Selection,
  run: (peer: Peer, first: Window, second?: Window) => Promise<T>,
) {
  if (o.with === undefined && o.withPin === undefined && !o.confirmShare)
    return withLive(bundle, o.pin, o, (client, m) =>
      run(client, { client, code: m.source.type === 'code' }),
    )
  if (!o.with || !o.withPin || !o.confirmShare) throw new Error('LIVE_CONFIRM_SHARE')
  const a = await loadLive(bundle, o.pin, o)
  const b = await loadLive(o.with, o.withPin, o)
  if ((a.source.type === 'code') === (b.source.type === 'code'))
    throw new Error('LIVE_DUPLICATE_APPLICATION')
  return withLive(bundle, o.pin, o, (first) =>
    withLive(o.with!, o.withPin!, o, async (second) =>
      run(
        await combine(first, second),
        { client: first, code: a.source.type === 'code' },
        { client: second, code: b.source.type === 'code' },
      ),
    ),
  )
}
