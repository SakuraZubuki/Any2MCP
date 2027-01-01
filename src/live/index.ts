import { randomUUID } from 'node:crypto'
import { WebData, initializeData } from './web-data.js'
import { mkdir, mkdtemp, rm, lstat } from 'node:fs/promises'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { VERSION } from '../version.js'
import {
  authorize,
  describe,
  desktop,
  loadLive,
  manifest,
  proof,
  seal,
  verifyApp,
  type Grant,
  type Manifest,
} from './manifest.js'
export { loadLive, type Grant } from './manifest.js'
import { publish } from '../publish.js'
import { save } from '../generate/deploy.js'
import { getNativeSource, openApplication, inspectNative } from './application.js'
import { batchEngines, priorPaths, retestDesktop } from './desktop-review.js'
import { compareNative } from './native-review.js'
import { createDesktop, openDesktop, getDesktopSource, type DesktopPreview } from './desktop.js'
import { openCode } from './code.js'
import { openExplorer } from './explore.js'
import { openWeb } from './web.js'
import {
  getSource,
  readCode,
  hash,
  jsonFile,
  mounted,
  type Source,
  type DesktopSource,
} from './local.js'
import type { LiveApp } from './types.js'
import { openChain, prepareComposition, type ComposeOptions } from './desktop-compose.js'

type Create = Grant & {
  auto?: boolean
  autoDocument?: boolean
  approveDocument?: string
  allowControl?: string[]
  allowTool?: string[]
  menus?: boolean
  menu?: string[]
  selectionText?: boolean
  blankDocument?: DesktopSource['blankDocument']
  approveVisible?: string
  approveTask?: string
  suggest?: string[]
  applySuggestions?: string
  approveSuggestions?: string
  suggestForm?: string
  discoverForm?: string
  suggestEffects?: string
  endpoint?: string
  model?: string
  discoverEffects?: boolean
  discoverChoice?: boolean
  approveChoice?: string
  discoverStepper?: boolean
  approveStepper?: string
  discoverSettings?: boolean
  approveSettings?: string
  discoverFields?: boolean
  approveFields?: string
  discoverOperations?: boolean
  approveOperations?: string
  confirmTrials?: boolean
  learnTask?: string
  discoverTask?: string
  learnText?: boolean
  discoverText?: boolean
  out: string
  asset?: string[]
  page?: string[]
  visible?: boolean
  only?: string[]
  expect?: string
}
async function open(
  s: Source,
  visible: boolean,
  expected?: Manifest['identity'],
  explore = false,
  edit = false,
  scope?: string[],
  workspace?: WebData,
): Promise<LiveApp> {
  if (s.type === 'native') return openApplication(s, !!expected, scope)
  if (s.type === 'chain') return openChain(s, expected)
  if (s.type === 'desktop') return openDesktop(s, expected, scope)
  if (s.type === 'code') {
    const initial = await readCode(s.file)
    if (initial.digest !== s.digest) throw new Error('LIVE_CHANGED')
    return openCode(initial.text)
  }
  const launch = (url: string) =>
    explore
      ? openExplorer(
          url,
          visible,
          edit,
          expected,
          scope,
          s.type === 'page' ? s.pages : undefined,
          workspace,
        )
      : openWeb(url, visible, expected, workspace)
  return s.type === 'url' ? launch(s.url) : mounted(s, launch)
}
function transport(directory: string, pin: string, edit: boolean, storeId?: string, s?: Source) {
  const image = s && desktop(s) ? s.image : undefined
  return {
    command: process.execPath,
    args: [
      fileURLToPath(new URL('../cli.js', import.meta.url)),
      'live-serve',
      resolve(directory),
      '--pin',
      pin,
      '--confirm-open',
      ...(edit ? ['--confirm-edit'] : []),
      ...(image ? ['--linux-image', image] : []),
      ...(s?.type === 'chain' && s.withImage ? ['--with-linux-image', s.withImage] : []),
      ...(s?.type === 'chain' ? ['--confirm-share'] : []),
      ...(storeId ? ['--confirm-store'] : []),
      ...(storeId && !edit ? ['--read-only'] : []),
    ],
    ...(process.env.ANY2MCP_BROWSER === 'chromium' ? { env: { ANY2MCP_BROWSER: 'chromium' } } : {}),
  }
}
function readName(s: Source) {
  if (s.type === 'native') return 'native_read'
  return desktop(s) ? 'desktop_read' : s.type === 'code' ? 'code_read' : 'web_read'
}
async function destination(path: string) {
  const dest = resolve(path)
  if (
    await lstat(dest).catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return null
    })
  )
    throw Error('LIVE_DESTINATION_EXISTS')
  return dest
}

export async function createLive(
  family: 'code' | 'web' | 'explore' | 'desktop' | 'native',
  target: string,
  o: Create,
) {
  authorize(o, false)
  if ((o.auto || o.autoDocument || o.approveDocument !== undefined) && family !== 'desktop')
    throw Error('DESKTOP_AUTO_SCOPE')
  if (
    family !== 'desktop' &&
    (o.suggest !== undefined ||
      o.applySuggestions !== undefined ||
      o.approveSuggestions !== undefined)
  )
    throw Error('DESKTOP_SUGGEST_SCOPE')
  if ((o.suggestForm !== undefined || o.discoverForm !== undefined) && family !== 'desktop')
    throw Error('DESKTOP_FORM_SCOPE')
  if (
    family !== 'desktop' &&
    (o.discoverEffects ||
      o.suggestEffects !== undefined ||
      o.endpoint !== undefined ||
      o.model !== undefined)
  )
    throw Error('DESKTOP_EFFECT_SCOPE')
  if ((o.approveChoice !== undefined || o.discoverChoice) && family !== 'desktop')
    throw Error('DESKTOP_CHOICE_SCOPE')
  if ((o.approveStepper !== undefined || o.discoverStepper) && family !== 'desktop')
    throw Error('DESKTOP_STEPPER_SCOPE')
  if ((o.approveSettings !== undefined || o.discoverSettings) && family !== 'desktop')
    throw Error('DESKTOP_SETTINGS_SCOPE')
  if ((o.approveFields !== undefined || o.discoverFields) && family !== 'desktop')
    throw Error('DESKTOP_FIELDS_SCOPE')
  if ((o.approveOperations !== undefined || o.discoverOperations) && family !== 'desktop')
    throw Error('DESKTOP_OPERATIONS_SCOPE')
  if (
    (o.approveTask !== undefined || o.discoverTask !== undefined || o.learnTask !== undefined) &&
    family !== 'desktop'
  )
    throw Error('DESKTOP_TASK_SCOPE')
  if ((o.learnText || o.discoverText) && family !== 'desktop') throw Error('DESKTOP_TEXT_SCOPE')
  if (o.selectionText && (family !== 'desktop' || !o.linuxImage || o.menu || o.menus))
    throw Error('DESKTOP_SELECTION_SCOPE')
  if (
    o.blankDocument !== undefined &&
    (family !== 'desktop' || !o.linuxImage || o.menu || o.menus || o.selectionText)
  )
    throw Error('DESKTOP_BLANK_SCOPE')
  if (o.linuxImage !== undefined && family !== 'desktop') throw Error('DESKTOP_IMAGE')
  if (
    o.confirmStore &&
    (!o.confirmEdit ||
      !['explore', 'web'].includes(family) ||
      !target.endsWith('.html') ||
      /^https?:/i.test(target))
  )
    throw new Error('LIVE_STORE_TARGET')
  if (family !== 'explore' && o.page?.length) throw new Error('LIVE_PAGES')
  const dest = await destination(o.out)
  const visible = family !== 'code' && !!o.visible
  let s: Source, app: LiveApp, preview: DesktopPreview | undefined
  if (family === 'desktop') {
    const desktop = await createDesktop(target, o)
    s = desktop.source
    preview = desktop.preview
    app = desktop
  } else {
    s =
      family === 'native'
        ? await getNativeSource(target, o)
        : await getSource(family, target, o.asset, o.page)
    app = await open(s, visible, undefined, family === 'explore', !!o.confirmEdit, o.only)
  }
  let m: Manifest
  try {
    const discovered = describe(app)
    const only = o.only ?? []
    const selected = discovered.filter(
      (t) =>
        (!t.mutates || o.confirmEdit) &&
        (!only.length || only.includes(t.name) || t.name === readName(s)),
    )
    if (
      !selected.some((t) => t.name === readName(s)) ||
      only.some((n) => !selected.some((t) => t.name === n)) ||
      new Set(selected.map((t) => t.name)).size !== selected.length
    )
      throw new Error('LIVE_SCOPE')
    if (o.confirmStore && !selected.some((t) => t.mutates)) throw new Error('LIVE_STORE_TARGET')
    m = manifest.parse({
      version: 1,
      engine: VERSION,
      source: s,
      ...(o.confirmStore ? { storeId: randomUUID() } : {}),
      ...(family === 'explore' ? { explore: true } : {}),
      visible,
      edit: selected.some((t) => t.mutates),
      identity: app.identity,
      actions: selected,
    })
  } finally {
    await app.close()
  }
  return publishLive(family, dest, m, o, preview)
}

async function publishLive(
  family: string,
  dest: string,
  m: Manifest,
  o: Grant,
  preview?: DesktopPreview,
  verify?: (client: Client) => Promise<void>,
) {
  const s = m.source
  const pin = seal(m)
  await mkdir(dirname(dest), { recursive: true, mode: 0o700 })
  const temp = await mkdtemp(join(dirname(dest), '.any2mcp-live-'))
  try {
    await save(join(temp, 'live.json'), m)
    if (m.storeId) await initializeData(temp, pin)
    await save(join(temp, 'mcp.json'), {
      mcpServers: {
        ['any2mcp_' +
        family +
        (m.explore || desktop(s) || s.type === 'native' ? '_' + pin.slice(0, 8) : '')]: transport(
          dest,
          pin,
          m.edit,
          m.storeId,
          s,
        ),
      },
    })
    if (m.storeId)
      await save(join(temp, 'read-only.mcp.json'), {
        mcpServers: { ['any2mcp_read_' + pin.slice(0, 8)]: transport(dest, pin, false, m.storeId) },
      })
    const report = {
      version: 1,
      application: family,
      pin,
      actions: m.actions.map((a) => a.name),
      edit: m.edit,
      ...(m.storeId ? { store: true } : {}),
      identity: m.identity,
      ...preview,
    }
    await save(join(temp, 'report.json'), report)
    // Verify the artifact over stdio before publication. Never execute a
    // program or argument vector read from an external MCP configuration.
    await withLive(temp, pin, o, async (client) => {
      const { tools, nextCursor } = await client.listTools()
      if (
        nextCursor ||
        !isDeepStrictEqual(tools.map((t) => t.name).sort(), report.actions.slice().sort())
      )
        throw new Error('LIVE_CATALOG')
      const response = await client.callTool({ name: readName(s), arguments: {} })
      if (response.isError || !response.structuredContent) throw new Error('LIVE_VERIFY')
      await verify?.(client)
    })
    await publish(temp, dest)
    return report
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

export async function composeDesktop(directory: string, o: ComposeOptions) {
  const apply = o.approvePlan !== undefined
  if (
    o.readOnly ||
    o.confirmStore ||
    (apply
      ? !o.out || !o.confirmOpen || !o.confirmEdit || !o.confirmTrials || o.confirmShare !== true
      : o.out !== undefined || o.confirmOpen || o.confirmEdit || o.confirmShare || o.confirmTrials)
  )
    throw Error('DESKTOP_COMPOSE_SCOPE')
  const prepared = await prepareComposition(directory, o)
  const { preview } = prepared
  if (!apply) return preview
  if (
    'choices' in preview
      ? !preview.choices.some((c) => c.approval === o.approvePlan)
      : o.approvePlan !== preview.approval
  )
    throw Error('DESKTOP_COMPOSE_APPROVAL')
  const dest = await destination(o.out!)
  const { source, verify } = 'learn' in prepared ? await prepared.learn() : prepared
  const app = await openChain(source)
  let m: Manifest
  try {
    m = manifest.parse({
      version: 1,
      engine: VERSION,
      source,
      edit: true,
      visible: false,
      identity: app.identity,
      actions: describe(app),
    })
  } finally {
    await app.close()
  }
  return publishLive('chain', dest, m, o, undefined, verify)
}

// A prior manifest is evidence only. Do not launch a path or transport read from it.
// Accept previous engines for review, never for execution under a different engine version.
const desktopEngines = [
  '0.39.0',
  '0.40.0',
  '0.41.0',
  '0.42.0',
  '0.43.0',
  '0.44.0',
  '0.45.0',
  '0.46.0',
  '0.47.0',
  '0.48.0',
  '0.49.0',
  '0.50.0',
  '0.51.0',
  ...batchEngines,
] as const
const priorDesktop = manifest.safeExtend({ engine: z.enum(desktopEngines) })
const priorNative = manifest.safeExtend({
  engine: z.enum(['0.35.0', '0.36.0', '0.37.0', '0.38.0', ...desktopEngines]),
})

export async function reviewNative(
  directory: string,
  target: string,
  o: Grant & {
    pin: string
    confirmTrials?: boolean
    expect?: string
    out?: string
  },
) {
  const parsed = priorNative.safeParse(await jsonFile(join(directory, 'live.json')))
  if (!parsed.success || hash(JSON.stringify(parsed.data)) !== o.pin) throw Error('LIVE_PIN')
  const before = parsed.data
  if (
    before.source.type !== 'native' ||
    before.explore ||
    before.visible ||
    before.storeId ||
    before.edit !== before.actions.some((t) => t.mutates) ||
    new Set(before.actions.map((t) => t.name)).size !== before.actions.length ||
    !before.actions.some((t) => t.name === 'native_read' && !t.mutates)
  )
    throw Error('LIVE_SCOPE')
  authorize(o, before.edit)
  if (!o.confirmTrials) throw Error('LIVE_CONFIRM_TRIALS')
  const dest = o.out === undefined ? undefined : await destination(o.out)
  const { info, source, provider, candidates } = await inspectNative(target)
  if (info.bundle !== before.identity.bundle) throw Error('LIVE_NATIVE_BUNDLE')
  if (o.expect !== undefined && source.digest !== o.expect) throw Error('LIVE_CHANGED')
  const sourceChanged = before.source.digest !== source.digest || before.source.file !== source.file
  if (dest && sourceChanged && !o.expect) throw Error('LIVE_NATIVE_EXPECT')
  const prior = before.actions.filter((t) => t.name !== 'native_read').map((t) => t.name)
  const selected = candidates.filter((n) => prior.includes(n))
  if (provider === 'office' && selected.length) authorize(o, true)
  const app = selected.length ? await openApplication(source, false, selected, true) : undefined
  try {
    const actions = app ? describe(app) : []
    const identity = app?.identity ?? {
      bundle: info.bundle,
      version: info.version,
      provider,
      candidates,
      verified: [],
      sourceDigest: source.digest,
      witnesses: {},
    }
    const diff = compareNative(before, { actions, identity })
    const report = {
      previousPin: o.pin,
      previousEngine: before.engine,
      sourceDigest: source.digest,
      ...diff,
      sourceChanged,
      reviewRequired: diff.reviewRequired || sourceChanged,
      pathChanged: before.source.file !== source.file,
      untried: candidates.filter((n) => !prior.includes(n)),
      failed: selected.filter((n) => !actions.some((a) => a.name === n)),
    }
    if (!dest || !app || !diff.unchanged.length) return { ...report, service: null }
    const keep = new Set(diff.unchanged)
    const safe = actions.filter((t) => t.name === 'native_read' || keep.has(t.name))
    const verified = safe.map((t) => t.name).filter((n) => n !== 'native_read')
    const witnesses = z.record(z.string(), proof).parse(identity.witnesses)
    const m = manifest.parse({
      version: 1,
      engine: VERSION,
      source,
      visible: false,
      edit: safe.some((t) => t.mutates),
      identity: {
        ...identity,
        verified,
        witnesses: Object.fromEntries(verified.map((n) => [n, witnesses[n]])),
      },
      actions: safe,
    })
    // The independent stdio startup verifies the narrowed manifest again.
    return { ...report, service: await publishLive('native', dest, m, o) }
  } finally {
    await app?.close()
  }
}

export async function reviewDesktop(
  directory: string,
  target: string,
  o: Grant & {
    pin: string
    confirmTrials?: boolean
    approveVisible?: string
    rebind?: string[]
    only?: string[]
    out?: string
  },
) {
  const parsed = priorDesktop.safeParse(await jsonFile(join(directory, 'live.json')))
  if (!parsed.success || hash(JSON.stringify(parsed.data)) !== o.pin) throw Error('LIVE_PIN')
  const m = parsed.data
  if (
    m.source.type !== 'desktop' ||
    !m.edit ||
    m.visible ||
    m.explore ||
    m.storeId ||
    o.readOnly ||
    o.confirmStore
  )
    throw Error('LIVE_SCOPE')
  const trials =
    o.approveVisible !== undefined || o.confirmTrials || o.confirmEdit || o.out !== undefined
  authorize(o, !!trials)
  if (trials && (!o.confirmTrials || !o.approveVisible)) throw Error('LIVE_CONFIRM_TRIALS')
  // An upgrade may name a different image, but must never fall back to a
  // same-named executable on the host or implicitly reuse the previous image.
  if (m.source.image && !o.linuxImage) throw Error('DESKTOP_IMAGE_GRANT')
  const before = { ...m, source: m.source }
  if ((m.source.suggestions || m.source.settingsApproval) && o.rebind !== undefined)
    throw Error('DESKTOP_REVIEW_BINDING')
  const paths = await priorPaths(before)
  if (
    o.only &&
    (!o.only.length ||
      new Set(o.only).size !== o.only.length ||
      o.only.some((n) => !paths.some((p) => p.action.name === n)))
  )
    throw Error('DESKTOP_REVIEW_SCOPE')
  const dest = o.out === undefined ? undefined : await destination(o.out)
  const source = await getDesktopSource(target, { linuxImage: o.linuxImage, menu: m.source.menus })
  const { report, kept } = await retestDesktop(before, paths, source, o, describe)
  if (!dest || !kept) return { ...report, service: null }
  const service = manifest.parse({
    version: 1,
    engine: VERSION,
    visible: false,
    edit: true,
    ...kept,
  })
  return { ...report, service: await publishLive('desktop', dest, service, o) }
}

export async function withLive<T>(
  directory: string,
  pin: string,
  grant: Grant,
  run: (client: Client, m: Manifest) => Promise<T>,
) {
  const m = await loadLive(directory, pin, grant)
  const client = new Client({ name: 'any2mcp-live-client', version: VERSION })
  try {
    await client.connect(
      new StdioClientTransport(transport(directory, pin, m.edit, m.storeId, m.source)),
    )
    return await run(client, m)
  } finally {
    await client.close()
  }
}

export async function liveRuntime(directory: string, pin: string, o: Grant) {
  const m = await loadLive(directory, pin, o)
  const workspace = m.storeId ? await WebData.open(directory, pin) : undefined
  const app = await open(
    m.source,
    m.visible,
    m.identity,
    m.explore,
    m.edit,
    m.actions.map((a) => a.name),
    workspace,
  )
  try {
    verifyApp(m, app)
    const server = new McpServer({ name: 'any2mcp-live', version: VERSION })
    let busy = false
    for (const a of m.actions) {
      const tool = app.tools.find((t) => t.name === a.name)!
      server.registerTool(
        a.name,
        {
          description: a.description,
          inputSchema: z.strictObject(tool.inputSchema),
          ...((m.explore && a.name === 'web_read') ||
          (desktop(m.source) && a.name === 'desktop_read') ||
          workspace ||
          tool.direction
            ? {
                _meta: {
                  ...(tool.direction ? { 'any2mcp/observed-direction': tool.direction } : {}),
                  ...((m.explore && a.name === 'web_read') ||
                  (desktop(m.source) && a.name === 'desktop_read')
                    ? { 'any2mcp/visible-controls': true }
                    : {}),
                  ...(workspace
                    ? {
                        'any2mcp/stored-action': !a.mutates
                          ? a.name === 'web_open_document' || a.name === 'web_search_documents'
                            ? 'navigate'
                            : 'read'
                          : (tool.storeHint ?? (a.name === 'web_add' ? 'create' : 'change')),
                      }
                    : {}),
                },
              }
            : {}),
          annotations: {
            readOnlyHint: !a.mutates,
            destructiveHint: (!!m.explore || desktop(m.source)) && a.mutates,
            openWorldHint: desktop(m.source),
          },
        },
        async (input) => {
          if (busy)
            return { isError: true, content: [{ type: 'text' as const, text: 'LIVE_BUSY' }] }
          busy = true
          try {
            await workspace?.check()
            const data = await tool.run(input)
            if (workspace) {
              const changed =
                a.mutates && data.applied !== false ? await app.saveData!() : undefined
              await workspace.check()
              data.appData = {
                revision: workspace.revision,
                ...(changed !== undefined ? { changed } : {}),
              }
            }
            return {
              content: [{ type: 'text' as const, text: JSON.stringify(data) }],
              structuredContent: data,
            }
          } catch (e) {
            const reason =
              e instanceof Error && /^(?:CODE|LIVE_WEB|DESKTOP)_[A-Z_]+$/.test(e.message)
                ? e.message
                : 'LIVE_OPERATION'
            return { isError: true, content: [{ type: 'text' as const, text: reason }] }
          } finally {
            busy = false
          }
        },
      )
    }
    for (const output of app.exports ?? [])
      server.registerResource(
        'export_' + output.extension,
        'live://session/export/' + output.extension,
        { mimeType: output.mediaType },
        async (uri) => {
          if (busy) throw Error('LIVE_BUSY')
          return {
            contents: [
              { uri: uri.href, mimeType: output.mediaType, blob: output.read().toString('base64') },
            ],
          }
        },
      )
    const capture = app.screenshot
    if (capture)
      server.registerResource(
        'current_view',
        'live://session/view',
        { mimeType: 'image/png' },
        async (uri) => {
          if (busy) throw new Error('LIVE_BUSY')
          busy = true
          try {
            await workspace?.check()
            return {
              contents: [
                {
                  uri: uri.href,
                  mimeType: 'image/png',
                  blob: (await capture()).toString('base64'),
                },
              ],
            }
          } finally {
            busy = false
          }
        },
      )
    return { server, close: app.close }
  } catch (e) {
    await app.close()
    throw e
  }
}

export async function serveLive(directory: string, pin: string, o: Grant) {
  const { server, close } = await liveRuntime(directory, pin, o)
  let closing = false
  const stop = () => {
    if (closing) return
    closing = true
    void server.close().finally(close)
  }
  process.stdin.once('end', stop)
  for (const s of ['SIGINT', 'SIGTERM'] as const) process.once(s, stop)
  try {
    await server.connect(new StdioServerTransport())
  } catch (e) {
    await close()
    throw e
  }
}
