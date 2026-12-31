import { realpath } from 'node:fs/promises'
import { digest } from '../generate/project.js'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { record } from './agent-model.js'
import { withLive } from './index.js'
import { desktopMode, loadLive, type Manifest, type Grant } from './manifest.js'

type Selection = Grant & {
  pin: string
  with?: string
  withPin?: string
  pipeText?: string
  pipeResult?: boolean
}
export type Window = {
  textResult?: boolean
  taskResult?: boolean
  client: Client
  kind: 'web' | 'code' | 'desktop' | 'native'
  code: boolean
}
type Peer = Pick<Client, 'listTools' | 'callTool'>
function liveWindow(client: Client, m: Manifest): Window {
  const { source } = m
  const kind =
    source.type === 'chain'
      ? 'desktop'
      : source.type === 'code' || source.type === 'desktop' || source.type === 'native'
        ? source.type
        : 'web'
  return {
    client,
    kind,
    code: kind === 'code',
    ...(desktopMode(source) === 'task' || source.type === 'chain' ? { taskResult: true } : {}),
    ...(desktopMode(source) === 'text' ? { textResult: true } : {}),
  }
}

async function inventory(client: Client, manifest: Manifest) {
  const page = await client.listTools()
  const approved = new Map(manifest.actions.map((a) => [a.name, a]))
  if (page.nextCursor !== undefined || page.tools.length !== approved.size || !page.tools.length)
    throw new Error('LIVE_CATALOG')
  for (const t of page.tools) {
    const a = approved.get(t.name)
    if (!a || a.description !== t.description || t.annotations?.readOnlyHint !== !a.mutates)
      throw new Error('LIVE_CATALOG')
  }
  return page.tools
}

// Keep the actual MCP sessions separate. A collision in either catalog puts
// both catalogs in stable namespaces, including their non-overlapping tools.
async function combine(first: Client, second: Client, a: Manifest, b: Manifest): Promise<Peer> {
  const left = await inventory(first, a)
  const right = await inventory(second, b)
  const names = new Set(left.map((t) => t.name))
  const overlap = right.some((t) => names.has(t.name))
  const registry = new Map<string, { client: Client; original: string; prefix: string }>()
  const tools: typeof left = []
  for (const [client, entries, prefix, label] of [
    [first, left, 'first_', 'First application (第一个窗口)'],
    [second, right, 'second_', 'Second application (第二个窗口)'],
  ] as const) {
    for (const tool of entries) {
      const name = overlap ? prefix + tool.name : tool.name
      if (registry.has(name)) throw new Error('LIVE_DUPLICATE_TOOL')
      registry.set(name, { client, original: tool.name, prefix: overlap ? prefix : '' })
      tools.push({ ...tool, name, description: label + ' · ' + tool.description })
    }
  }
  return {
    listTools: async () => ({ tools: structuredClone(tools) }),
    callTool: async (params, schema, options) => {
      // Only an exact alias in the approved registry can reach either process.
      const target = registry.get(params.name)
      if (!target) throw new Error('LIVE_SCOPE')
      const result = await target.client.callTool(
        { ...params, name: target.original },
        schema,
        options,
      )
      // Web and desktop views advertise available actions after each interaction. Keep
      // those names consistent with listTools without editing any page text.
      const view = result.structuredContent
      if (!target.prefix || !record(view) || !Array.isArray(view.controls)) return result
      const controls = view.controls.map((c: unknown) => {
        if (!record(c) || typeof c.tool !== 'string') return c
        const tool = target.prefix + c.tool
        if (registry.get(tool)?.client !== target.client) throw new Error('LIVE_CATALOG')
        return { ...c, tool }
      })
      const structuredContent = { ...view, controls }
      const content = [{ type: 'text' as const, text: JSON.stringify(structuredContent) }]
      return { ...result, structuredContent, content }
    },
  }
}

export async function connected<T>(
  bundle: string,
  o: Selection,
  run: (peer: Peer, first: Window, second?: Window) => Promise<T>,
) {
  const { pin, with: other, withPin, confirmShare, confirmOpen, confirmEdit, confirmStore } = o
  const grant = {
    linuxImage: o.linuxImage,
    confirmOpen,
    confirmEdit,
    confirmStore,
    readOnly: o.readOnly,
  }
  if (other === undefined && withPin === undefined) {
    if (o.pipeText !== undefined || o.pipeResult) throw Error('LIVE_PIPE_SCOPE')
    const single = { ...grant, confirmShare, withLinuxImage: o.withLinuxImage }
    if (confirmShare) {
      // Sharing with no second selection only makes sense for a pinned two-app tool.
      if (
        confirmShare !== true ||
        !digest.safeParse(pin).success ||
        (await loadLive(bundle, pin, single)).source.type !== 'chain'
      )
        throw Error('LIVE_CONFIRM_SHARE')
    }
    return withLive(bundle, pin, single, (client, m) => run(client, liveWindow(client, m)))
  }
  if (!other || !withPin || confirmShare !== true) throw new Error('LIVE_CONFIRM_SHARE')
  // Verify both revisions and both permission sets before opening any window.
  const left = await realpath(bundle)
  const right = await realpath(other)
  const a = await loadLive(left, pin, grant)
  const otherGrant = { ...grant, linuxImage: o.withLinuxImage ?? o.linuxImage }
  const b = await loadLive(right, withPin, otherGrant)
  if (
    o.withLinuxImage !== undefined &&
    (a.source.type !== 'desktop' || b.source.type !== 'desktop')
  )
    throw Error('DESKTOP_IMAGE_GRANT')
  if (
    (o.pipeText !== undefined || o.pipeResult) &&
    (desktopMode(a.source) !== (o.pipeResult ? 'task' : 'text') || !desktopMode(b.source))
  )
    throw Error('LIVE_PIPE_SCOPE')
  if (left === right || pin === withPin) throw new Error('LIVE_DUPLICATE_APPLICATION')
  return withLive(left, pin, grant, (first) =>
    withLive(right, withPin, otherGrant, async (second) =>
      run(await combine(first, second, a, b), liveWindow(first, a), liveWindow(second, b)),
    ),
  )
}
