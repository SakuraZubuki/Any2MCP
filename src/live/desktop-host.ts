import { spawn } from 'node:child_process'
import { mkdtemp, rm, realpath, readdir, lstat, readlink, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import { desktopSource, hash, regular, type DesktopSource } from './local.js'
import { parseJson } from '../strict-json.js'

type Options = {
  confirmEdit?: boolean
  allowControl?: string[]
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
  ensureDesktop(!options.asset?.length && !options.visible, 'SCOPE')
  ensureDesktop(!whole || !labels.length, 'SCOPE')
  ensureDesktop(
    labels.every(
      (s) => s.trim() === s && s.length > 0 && s.length <= 120 && !/[\p{Cc}]/u.test(s),
    ) && new Set(labels).size === labels.length,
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
    trials: !!options.confirmTrials,
  })
}

export async function verifyApp(source: DesktopSource) {
  ensureDesktop((await fingerprint(source.file)) === source.digest, 'CHANGED')
}
const control = z.strictObject({
  label: z.string().min(1).max(120),
  path: z.array(z.int().nonnegative()).max(18),
  role: z.string().min(1).max(64),
  kind: z.enum(['text', 'multiline', 'press', 'check', 'radio', 'range']),
  identifier: z.string().max(96),
  disabled: z.boolean(),
  value: z.union([z.boolean(), z.string().max(4096)]).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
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
    const processChild = spawn('/usr/bin/swift', [swift, source.file, root], {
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
