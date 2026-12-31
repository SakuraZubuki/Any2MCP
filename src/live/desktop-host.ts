import { spawn } from 'node:child_process'
import { mkdtemp, rm, realpath, readdir, lstat, readlink, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import {
  desktopSource,
  desktopMenus,
  desktopSelection,
  desktopLabel,
  hash,
  regular,
  type DesktopSource,
} from './local.js'
import { parseJson } from '../strict-json.js'

type Options = {
  confirmEdit?: boolean
  allowControl?: string[]
  allowTool?: string[]
  menus?: boolean
  menu?: string[]
  approveVisible?: string
  confirmTrials?: boolean
  only?: string[]
  asset?: string[]
  visible?: boolean
}
export function ensureDesktop(value: unknown, code: string): asserts value {
  if (!value) throw new Error('DESKTOP_' + code)
}

// Cover executable, metadata, resources and embedded frameworks. Never walk
// symlinked directories or accept links that leave the selected bundle.
async function fingerprint(file: string) {
  ensureDesktop(process.platform === 'darwin', 'PLATFORM')
  ensureDesktop(
    file.endsWith('.app') && file === (await realpath(file)) && (await lstat(file)).isDirectory(),
    'BUNDLE',
  )
  const entries: string[][] = []
  let size = 0,
    nodes = 0
  async function visit(directory: string, depth: number) {
    ensureDesktop(depth <= 28, 'LIMIT')
    const list = await readdir(join(file, directory), { withFileTypes: true })
    for (const item of list.sort((a, b) =>
      Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)),
    )) {
      ensureDesktop(++nodes <= 12000, 'LIMIT')
      const relative = join(directory, item.name),
        path = join(file, relative)
      if (item.isDirectory()) await visit(relative, depth + 1)
      else if (item.isSymbolicLink()) {
        const target = await realpath(path)
        ensureDesktop(target.startsWith(file + sep), 'LINK')
        entries.push([relative, 'link', await readlink(path)])
      } else {
        ensureDesktop(item.isFile(), 'BUNDLE')
        const stat = await lstat(path)
        size += stat.size
        ensureDesktop(size <= 384 * 1024 * 1024, 'LIMIT')
        const data = stat.size ? await regular(path, 160 * 1024 * 1024) : Buffer.alloc(0)
        entries.push([relative, 'file', String(stat.mode), hash(data)])
      }
    }
  }
  await visit('', 0)
  ensureDesktop(
    entries.some(([p]) => p === 'Contents/Info.plist') &&
      entries.some(([p]) => p!.startsWith('Contents/MacOS/')),
    'BUNDLE',
  )
  return hash(JSON.stringify(entries))
}
export async function getDesktopSource(target: string, options: Options) {
  const labels = options.allowControl ?? []
  const whole = options.approveVisible !== undefined
  const selected = options.allowTool ?? []
  const menus = options.menu ?? []
  ensureDesktop(desktopMenus.safeParse(menus).success, 'SCOPE')
  ensureDesktop(
    !selected.length || (whole && desktopSelection.safeParse(selected).success),
    'SCOPE',
  )
  ensureDesktop(!whole || !menus.length || selected.length > 0, 'SCOPE')
  ensureDesktop(!options.asset?.length && !options.visible, 'SCOPE')
  ensureDesktop(!whole || !labels.length, 'SCOPE')
  ensureDesktop(
    labels.length <= 64 &&
      labels.every((s) => desktopLabel.safeParse(s).success) &&
      new Set(labels.map((s) => s.normalize('NFC'))).size === labels.length,
    'SCOPE',
  )
  ensureDesktop(!!options.confirmEdit === (whole || labels.length > 0), 'SCOPE')
  ensureDesktop(
    !options.confirmTrials || (options.confirmEdit && !options.only?.length),
    'TRIAL_SCOPE',
  )
  ensureDesktop(!whole || /^[a-f0-9]{64}$/.test(options.approveVisible!), 'APPROVAL')
  const file = await realpath(resolve(target))
  return desktopSource.parse({
    type: 'desktop',
    file,
    digest: await fingerprint(file),
    controls: labels.slice().sort(),
    ...(whole ? { approval: options.approveVisible } : {}),
    ...(selected.length ? { selected } : {}),
    ...(options.menus || menus.length ? { menus } : {}),
    trials: !!options.confirmTrials,
  })
}

export async function verifyApp(source: DesktopSource) {
  ensureDesktop((await fingerprint(source.file)) === source.digest, 'CHANGED')
}
const roles = {
  text: 'AXTextField',
  multiline: 'AXTextArea',
  press: 'AXButton',
  check: 'AXCheckBox',
  radio: 'AXRadioButton',
  range: 'AXSlider',
  menu: 'AXMenuItem',
} as const
export const control = z
  .strictObject({
    label: desktopLabel,
    path: z.array(z.int().nonnegative()).max(18),
    role: z.string().min(1).max(64),
    kind: z.enum(['text', 'multiline', 'press', 'check', 'radio', 'range', 'menu']),
    groups: z.array(desktopLabel).min(1).max(6).optional(),
    identifier: z.string().max(96),
    disabled: z.boolean(),
    value: z.union([z.boolean(), z.string().max(4096)]).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
  })
  .refine((c) => {
    if (roles[c.kind] !== c.role) return false
    if (c.kind === 'range')
      return (
        c.min !== undefined &&
        c.max !== undefined &&
        c.min < c.max &&
        typeof c.value === 'string' &&
        c.value.trim() !== '' &&
        Number(c.value) >= c.min &&
        Number(c.value) <= c.max
      )
    if (c.min !== undefined || c.max !== undefined) return false
    if (c.kind === 'check' || c.kind === 'radio') return typeof c.value === 'boolean'
    if (c.kind === 'text' || c.kind === 'multiline') return typeof c.value === 'string'
    return c.value === undefined && (c.kind !== 'menu' || c.groups !== undefined)
  })
export type DesktopControl = z.infer<typeof control>
const response = z.strictObject({
  bundle: z
    .string()
    .regex(/^[a-zA-Z0-9.-]{1,255}$/)
    .optional(),
  view: z.strictObject({
    title: z.string().max(240),
    lines: z.array(z.string().max(16384)).max(180),
    controls: z.array(control).max(64),
    menus: z.array(desktopLabel).max(64).optional(),
  }),
})
export type DesktopView = z.infer<typeof response>['view']
const file = fileURLToPath(new URL('../../runtime/macos/Session.swift', import.meta.url))
export async function script() {
  return regular(file, 128 * 1024)
}

export async function startApp(source: DesktopSource, bridge: Buffer) {
  await verifyApp(source)
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-ax-'))
  const swift = join(root, 'Session.swift')
  try {
    await writeFile(swift, bridge, { mode: 0o600, flag: 'wx' })
    const menuArgs = source.menus === undefined ? [] : [JSON.stringify(source.menus)]
    const processChild = spawn('/usr/bin/swift', [swift, source.file, root, ...menuArgs], {
      cwd: root,
      env: {
        PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
        HOME: process.env.HOME,
        LANG: 'en_US.UTF-8',
        TMPDIR: tmpdir(),
      },
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const lines = createInterface({ input: processChild.stdout })[Symbol.asyncIterator]()
    let exited = false,
      invalid = false,
      pending = false
    const finished = new Promise<void>((resolve) => {
      processChild.once('close', () => {
        exited = true
        resolve()
      })
    })
    processChild.once('error', () => {
      invalid = true
    })
    processChild.stdin.on('error', () => {
      invalid = true
    })
    let stopped: Promise<void> | undefined
    async function stop() {
      processChild.stdin.end()
      const timer = setTimeout(() => {
        if (!exited) processChild.kill('SIGTERM')
      }, 18000)
      await finished
      clearTimeout(timer)
      await rm(root, { recursive: true, force: true, maxRetries: 3 })
    }
    const close = () => (stopped ??= stop())
    async function request(input?: { target?: DesktopControl; value?: unknown }) {
      ensureDesktop(!pending && !invalid && !exited && !stopped, 'CLOSED')
      pending = true
      let timer: NodeJS.Timeout | undefined
      try {
        if (input) processChild.stdin.write(JSON.stringify(input) + '\n')
        const line = await Promise.race([
          lines.next(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('DESKTOP_TIMEOUT')), input ? 7000 : 25000)
          }),
        ])
        ensureDesktop(!line.done && line.value.length < 256 * 1024, 'SESSION')
        const raw = parseJson(Buffer.from(line.value))
        const error = z
          .strictObject({ error: z.string().regex(/^DESKTOP_[A-Z_]+$/) })
          .safeParse(raw)
        if (error.success) throw new Error(error.data.error)
        const parsed = response.safeParse(raw)
        ensureDesktop(parsed.success, 'RESPONSE')
        const { view } = parsed.data
        ensureDesktop((source.menus !== undefined) === (view.menus !== undefined), 'RESPONSE')
        for (const c of view.controls) {
          if (c.kind === 'menu')
            ensureDesktop(
              c.groups?.length &&
                source.menus?.includes(c.groups[0]!) &&
                view.menus?.includes(c.groups[0]!),
              'RESPONSE',
            )
        }
        return parsed.data
      } catch (e) {
        invalid = true
        throw e
      } finally {
        clearTimeout(timer)
        pending = false
      }
    }
    try {
      const { bundle, view } = await request()
      ensureDesktop(bundle, 'BUNDLE')
      return {
        bundle,
        view,
        close,
        read: async () => (await request({})).view,
        act: async (target: DesktopControl, value?: unknown) =>
          (await request({ target, value })).view,
      }
    } catch (e) {
      await close()
      throw e
    }
  } catch (e) {
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
    throw e
  }
}
export type DesktopHost = Awaited<ReturnType<typeof startApp>>
