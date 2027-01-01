import { isDeepStrictEqual } from 'node:util'
import { inspectLinux, linuxDriver } from './linux.js'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, realpath, readdir, lstat, readlink, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import {
  desktopSource,
  dialogItem,
  desktopLesson,
  taskExamples,
  jsonFile,
  desktopMenus,
  desktopSelection,
  desktopLabel,
  hash,
  regular,
  type DesktopSource,
  type DesktopLaunch,
} from './local.js'
import { parseJson } from '../strict-json.js'

export type DesktopOptions = DesktopLaunch & {
  linuxImage?: string
  confirmEdit?: boolean
  allowControl?: string[]
  allowTool?: string[]
  menus?: boolean
  menu?: string[]
  approveVisible?: string
  confirmTrials?: boolean
  learnTask?: string
  discoverTask?: string
  learnText?: boolean
  discoverText?: boolean
  discoverForm?: string
  discoverEffects?: boolean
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
export async function getDesktopSource(target: string, options: DesktopOptions) {
  const labels = options.allowControl ?? []
  const whole = options.approveVisible !== undefined
  const selected = options.allowTool ?? []
  const menus = options.menu ?? []
  ensureDesktop(desktopMenus.safeParse(menus).success && !(options.menus && menus.length), 'SCOPE')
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
  ensureDesktop(
    !!options.confirmEdit === (whole || labels.length > 0 || !!options.openDialog),
    'SCOPE',
  )
  ensureDesktop(
    !options.confirmTrials || (options.confirmEdit && !options.only?.length),
    'TRIAL_SCOPE',
  )
  ensureDesktop(!whole || /^[a-f0-9]{64}$/.test(options.approveVisible!), 'APPROVAL')
  ensureDesktop(
    !options.learnText ||
      (options.confirmTrials && menus.length && (selected.length === 2 || selected.length === 3)),
    'TEXT_SCOPE',
  )
  ensureDesktop(
    !options.discoverText ||
      (!options.learnText &&
        options.confirmTrials &&
        menus.length &&
        selected.length >= 2 &&
        selected.length <= 7),
    'TEXT_SCOPE',
  )
  ensureDesktop(
    options.discoverForm === undefined ||
      (options.confirmTrials &&
        whole &&
        selected.length >= 1 &&
        selected.length <= 4 &&
        typeof options.discoverForm === 'string' &&
        /^desktop_set_[a-z0-9_]{1,51}$/.test(options.discoverForm) &&
        !selected.includes(options.discoverForm) &&
        !options.discoverEffects &&
        !options.learnText &&
        !options.discoverText &&
        !options.menus &&
        !menus.length &&
        options.discoverTask === undefined &&
        options.learnTask === undefined),
    'FORM_SCOPE',
  )
  ensureDesktop(
    !options.discoverEffects ||
      (options.confirmTrials &&
        whole &&
        selected.length >= 2 &&
        selected.length <= 6 &&
        !options.learnText &&
        !options.discoverText &&
        !options.menus &&
        options.discoverTask === undefined &&
        options.learnTask === undefined),
    'EFFECT_SCOPE',
  )
  const taskFile = options.discoverTask ?? options.learnTask
  ensureDesktop(
    taskFile === undefined ||
      ((options.discoverTask === undefined || options.learnTask === undefined) &&
        options.confirmTrials &&
        whole &&
        selected.length &&
        selected.length <= 16 &&
        !options.discoverText &&
        !options.learnText),
    'TASK_SCOPE',
  )
  const task =
    taskFile === undefined
      ? undefined
      : options.discoverTask !== undefined
        ? { ...taskExamples.parse(await jsonFile(taskFile)), discover: true as const }
        : desktopLesson.parse(await jsonFile(taskFile))
  const linux = options.linuxImage !== undefined || process.platform === 'linux'
  if (linux) {
    ensureDesktop(!labels.length, 'SCOPE')
    ensureDesktop(
      !whole || (options.confirmTrials && selected.length && selected.length <= 16),
      'TRIAL_SCOPE',
    )
  }
  const file = linux ? target : await realpath(resolve(target))
  return desktopSource.parse({
    type: 'desktop',
    file,
    ...(linux
      ? await inspectLinux(file, options.linuxImage, options.blankDocument)
      : { digest: await fingerprint(file) }),
    controls: labels.slice().sort(),
    ...(options.selectionText && { selectionText: true }),
    ...(options.blankDocument !== undefined && { blankDocument: options.blankDocument }),
    ...(options.openDialog !== undefined && { openDialog: options.openDialog }),
    ...(whole ? { approval: options.approveVisible } : {}),
    ...(selected.length
      ? {
          selected:
            options.discoverEffects || options.discoverText || options.discoverTask !== undefined
              ? [...selected].sort()
              : selected,
        }
      : {}),
    ...(options.menus || menus.length ? { menus } : {}),
    trials: !!options.confirmTrials,
    ...(options.learnText ? { learnText: true } : {}),
    ...(options.discoverText ? { discoverText: true } : {}),
    ...(options.discoverForm !== undefined ? { formResult: options.discoverForm } : {}),
    ...(options.discoverEffects ? { discoverEffects: true } : {}),
    ...(task ? { task } : {}),
  })
}

export async function verifyApp(source: DesktopSource) {
  if (source.linux) {
    const current = await inspectLinux(source.file, source.image, source.blankDocument)
    ensureDesktop(
      current.digest === source.digest && isDeepStrictEqual(current.linux, source.linux),
      'CHANGED',
    )
    return
  }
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
const atspi: Record<keyof typeof roles, string[]> = {
  text: ['ENTRY', 'TEXT'],
  multiline: ['TEXT', 'ENTRY', 'DRAWING_AREA'],
  press: ['PUSH_BUTTON', 'TOGGLE_BUTTON', 'BUTTON'],
  check: ['CHECK_BOX'],
  radio: ['RADIO_BUTTON'],
  range: ['SLIDER', 'SPIN_BUTTON'],
  menu: ['MENU_ITEM'],
}
const nodePath = z.array(z.int().nonnegative()).max(32)
const requiredPath = nodePath.min(1)
export const control = z
  .strictObject({
    label: desktopLabel,
    path: nodePath,
    selection: z
      .strictObject({
        body: requiredPath,
        selectAll: requiredPath,
        paste: requiredPath,
        copy: requiredPath,
        cut: requiredPath,
        undo: requiredPath,
        redo: requiredPath,
      })
      .optional(),
    role: z.string().min(1).max(64),
    kind: z.enum(['text', 'multiline', 'press', 'check', 'radio', 'range', 'menu']),
    groups: z.array(desktopLabel).min(1).max(6).optional(),
    identifier: z.string().max(96),
    disabled: z.boolean(),
    selected: z.string().min(1).max(4096).optional(),
    value: z.union([z.boolean(), z.string().max(4096)]).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
  })
  .refine((c) => {
    if (c.selection || c.role === 'DRAWING_AREA')
      return (
        c.role === 'DRAWING_AREA' &&
        c.kind === 'multiline' &&
        c.selection &&
        c.label === 'Document' &&
        !c.identifier &&
        !c.disabled &&
        !c.groups &&
        !c.selected &&
        c.min === undefined &&
        c.max === undefined &&
        (c.value === undefined || typeof c.value === 'string') &&
        isDeepStrictEqual(c.path, c.selection.body) &&
        new Set(Object.values(c.selection).map((p) => JSON.stringify(p))).size === 7
      )
    if (roles[c.kind] !== c.role && !atspi[c.kind].includes(c.role)) return false
    if (
      c.selected !== undefined &&
      (c.kind !== 'multiline' || typeof c.value !== 'string' || !c.value.includes(c.selected))
    )
      return false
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
    if (c.role === 'TOGGLE_BUTTON') return c.value === undefined || typeof c.value === 'boolean'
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
    controls: z.array(control).max(128),
    clock: z
      .strictObject({
        line: z.int().min(0).max(179),
        path: control.shape.path.min(1),
        identifier: z.string().min(1).max(96),
      })
      .optional(),
    calculation: z
      .strictObject({
        path: control.shape.path.min(1),
        value: z
          .string()
          .max(16)
          .regex(/^(?:= (?:0|−?[1-9][0-9]{0,11}))?$/),
      })
      .optional(),
    menus: z.array(desktopLabel).max(64).optional(),
    dialogItems: z.array(dialogItem).min(1).max(16).optional(),
    dialog: z
      .strictObject({
        frame: z.string().max(240),
        menuPath: requiredPath,
        tablePath: requiredPath,
        columns: z.array(desktopLabel).min(1).max(16),
        checks: z
          .array(z.strictObject({ path: requiredPath, label: desktopLabel, checked: z.boolean() }))
          .max(16),
      })
      .optional(),
  }),
})
export type DesktopView = z.infer<typeof response>['view']
export async function script(linux = false) {
  const file = linux ? '../../runtime/linux/Session.py' : '../../runtime/macos/Session.swift'
  return regular(fileURLToPath(new URL(file, import.meta.url)), 128 * 1024)
}

export async function startApp(source: DesktopSource, bridge: Buffer) {
  await verifyApp(source)
  const linux = !!source.linux
  if (linux) ensureDesktop(source.image || process.getuid?.() !== 0, 'PERMISSION')
  const root = await mkdtemp(join(linux && !source.image ? '/tmp' : tmpdir(), 'any2mcp-desktop-'))
  const driver = join(root, 'Session.swift')
  try {
    if (!linux) await writeFile(driver, bridge, { mode: 0o600, flag: 'wx' })
    const menuArgs = source.menus === undefined ? [] : [JSON.stringify(source.menus)]
    const job = linux
      ? linuxDriver(
          bridge.toString('utf8'),
          source.file,
          root,
          source.image,
          source.menus,
          source.selectionText,
          source.blankDocument,
          source.openDialog,
          source.linux?.launch,
        )
      : {
          command: '/usr/bin/swift',
          args: [driver, source.file, root, ...menuArgs],
          env: {
            PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
            HOME: process.env.HOME,
            LANG: 'en_US.UTF-8',
            TMPDIR: tmpdir(),
          },
        }
    const processChild = spawn(job.command, job.args, {
      cwd: root,
      detached: linux,
      env: job.env,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const lines = createInterface({ input: processChild.stdout })[Symbol.asyncIterator]()
    // The D-Bus activated AT-SPI registry can inherit the launcher's stdout.
    // Consume its one known startup message, never arbitrary non-JSON noise.
    let startup = true
    const nextReply = async () => {
      const line = await lines.next()
      const first = startup
      startup = false
      if (
        linux &&
        first &&
        !line.done &&
        line.value ===
          'SpiRegistry daemon is running with well-known name - org.a11y.atspi.Registry'
      )
        return lines.next()
      return line
    }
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
      const timer = setTimeout(
        () => {
          if (exited) return
          if (linux && processChild.pid) {
            try {
              process.kill(-processChild.pid, 'SIGKILL')
            } catch {
              /* already exited */
            }
          } else processChild.kill('SIGTERM')
        },
        linux ? 5000 : 18000,
      )
      await finished
      clearTimeout(timer)
      await rm(root, { recursive: true, force: true, maxRetries: 3 })
    }
    const close = () => (stopped ??= stop())
    async function request(input?: {
      target?: DesktopControl
      value?: unknown
      strictView?: true
    }) {
      ensureDesktop(!pending && !invalid && !exited && !stopped, 'CLOSED')
      pending = true
      let timer: NodeJS.Timeout | undefined
      try {
        if (input) processChild.stdin.write(JSON.stringify(input) + '\n')
        const line = await Promise.race([
          nextReply(),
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
        ensureDesktop(
          linux ||
            (!view.calculation && !view.clock && view.controls.every((c) => c.path.length <= 18)),
          'RESPONSE',
        )
        // Keep every observed control in the fingerprint. Identically labeled
        // menu triggers cannot become candidates or expand the grant budget.
        if (view.controls.length > 64) {
          const repeated = view.controls.filter(
            (c) =>
              c.role === 'TOGGLE_BUTTON' &&
              c.label === 'Menu' &&
              !c.groups &&
              !c.identifier &&
              c.value === false,
          )
          ensureDesktop(
            linux &&
              view.calculation &&
              repeated.length >= 2 &&
              view.controls.length - repeated.length <= 64 &&
              new Set(view.controls.map((c) => JSON.stringify(c.path))).size ===
                view.controls.length,
            'RESPONSE',
          )
        }
        if (source.menus) {
          const roots = view.menus!
          ensureDesktop(
            source.menus.every((root) => roots.includes(root)) &&
              new Set(roots.map((root) => root.normalize('NFC'))).size === roots.length,
            'RESPONSE',
          )
        }
        if (view.dialogItems)
          ensureDesktop(
            linux &&
              source.menus &&
              view.dialogItems.every(([heading]) => source.menus!.includes(heading)),
            'DIALOG_SCOPE',
          )
        ensureDesktop(!!source.openDialog === !!view.dialog, 'DIALOG_SCOPE')
        if (view.dialog) {
          const fields = view.controls.filter((c) => c.kind !== 'press')
          ensureDesktop(
            source.image &&
              !view.clock &&
              !view.calculation &&
              view.title &&
              fields.length === 1 &&
              (fields[0]?.kind === 'multiline' || fields[0]?.kind === 'text') &&
              !fields[0].disabled &&
              view.controls.length >= 2 &&
              view.controls.length <= 16 &&
              (view.lines.length === 0 || view.lines.length === view.dialog.columns.length),
            'DIALOG_SCOPE',
          )
        }
        if (source.blankDocument) {
          const fields = view.controls.filter((c) => c.kind !== 'press')
          ensureDesktop(
            source.image &&
              !view.clock &&
              !view.calculation &&
              fields.length === 1 &&
              fields[0]?.kind === 'multiline' &&
              !fields[0].groups &&
              !fields[0].disabled,
            'BLANK_SCOPE',
          )
        }
        if (source.selectionText)
          ensureDesktop(
            source.image &&
              !view.clock &&
              !view.calculation &&
              view.controls.length === 1 &&
              view.controls[0]?.selection,
            'SELECTION_SCOPE',
          )
        for (const c of view.controls) {
          ensureDesktop(!c.selection || source.selectionText, 'SELECTION_SCOPE')
          ensureDesktop(
            linux ? atspi[c.kind].includes(c.role) : roles[c.kind] === c.role,
            'RESPONSE',
          )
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
        act: async (target: DesktopControl, value?: unknown, strictView?: true) =>
          (await request({ target, value, strictView })).view,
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
