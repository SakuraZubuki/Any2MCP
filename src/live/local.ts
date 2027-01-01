import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { basename, dirname, resolve, join } from 'node:path'
import { z } from 'zod'
import { endpoint, digest } from '../generate/project.js'
import { identifier } from '../primitives.js'
import { parseJson } from '../strict-json.js'
import { suitableForTrial } from './desktop-task-suggest.js'

export const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex')
export async function regular(file: string, limit: number, seen?: Set<string>) {
  const f = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch(() => {
    throw new Error('LIVE_FILE')
  })
  try {
    const info = await f.stat()
    if (!info.isFile() || info.size < 1 || info.size > limit) throw new Error('LIVE_FILE')
    if (seen) {
      const id = info.dev + ':' + info.ino
      if (seen.has(id)) throw new Error('LIVE_PAGES')
      seen.add(id)
    }
    const bytes = Buffer.alloc(info.size + 1)
    const { bytesRead } = await f.read(bytes, 0, bytes.length, 0)
    const after = await f.stat()
    if (bytesRead !== info.size || after.ctimeMs !== info.ctimeMs || after.size !== info.size)
      throw new Error('LIVE_FILE')
    return bytes.subarray(0, bytesRead)
  } finally {
    await f.close()
  }
}
export const jsonFile = async (file: string) => parseJson(await regular(file, 512 * 1024))
const absolute = z
  .string()
  .max(4096)
  .min(1)
  .refine((p) => resolve(p) === p && !/[\0\r\n]/.test(p))
const asset = z
  .string()
  .max(256)
  .regex(/^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(?:js|css)$/)
const pagePath = z
  .string()
  .max(256)
  .regex(/^(?:[A-Za-z0-9_-]{1,64}\/)*[A-Za-z0-9_-]+\.html$/)
const pageList = z.array(pagePath).min(1).max(12)
function distinctPages(file: string, pages: string[]) {
  const entry = basename(file)
  return pagePath.safeParse(entry).success && new Set([entry, ...pages]).size === pages.length + 1
}
export const desktopLabel = z
  .string()
  .min(1)
  .max(120)
  .refine((s) => s === s.trim() && !/[\p{Cc}\p{Cf}]/u.test(s))
export const desktopMenus = z
  .array(desktopLabel)
  .max(6)
  .refine((list) => new Set(list.map((s) => s.normalize('NFC'))).size === list.length)
export const desktopSelection = z
  .array(z.string().regex(/^desktop_[a-z0-9_]{1,55}$/))
  .min(1)
  .max(64)
  .refine((a) => !a.includes('desktop_read') && new Set(a).size === a.length)
export const linuxImage = z.string().regex(/^sha256:[a-f0-9]{64}$/)
export const linuxRegistration = z.strictObject({
  name: z
    .string()
    .min(1)
    .max(240)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u),
  launcher: z.string().regex(/^\/usr\/share\/applications\/[\w.+-]{1,180}\.desktop$/),
  launcherDigest: digest,
  executableDigest: digest,
  launch: z
    .union([
      z.literal('-b'),
      z.strictObject({ python: z.string().regex(/^\/usr\/bin\/python3\.\d{1,2}$/), digest }),
    ])
    .optional(),
})
const taskValue = z
  .string()
  .min(1)
  .regex(/^[^\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\p{Cs}]*$/u)
// The desktop bridges enforce UTF-16 limits. JSON Schema maxLength counts code points.
const taskText = (limit: number) => taskValue.max(limit).refine((s) => s.length <= limit)
export const taskString = taskText(512)
export const taskOutput = taskText(4096)
const example = z.strictObject({
  input: z
    .record(identifier, taskString)
    .refine((input) => Object.keys(input).length >= 1 && Object.keys(input).length <= 3),
  output: taskOutput,
})
const traceStep = z.union([desktopLabel, z.strictObject({ tool: desktopLabel, value: taskString })])
export const taskExamples = z.strictObject({
  name: identifier.refine((n) => /^[a-z][a-z0-9_]{0,38}$/.test(n)),
  repeat: z.literal(true).optional(),
  training: z.array(example).min(2).max(7),
  heldOut: z.array(example).min(1).max(2),
})
export const desktopLesson = taskExamples.extend({
  integerRange: z
    .strictObject({ min: z.int(), max: z.int() })
    .refine(({ min, max }) => min < max)
    .describe(
      'With explicit steps only, require every input to be an integer string from min to max inclusive. Use min < max and omit leading zeros, + and -0.',
    )
    .optional(),
  training: z
    .array(example.extend({ steps: z.array(traceStep).min(1).max(24) }))
    .min(2)
    .max(7),
})
export type DesktopLesson = z.infer<typeof desktopLesson>
const desktopTask = z.union([desktopLesson, taskExamples.extend({ discover: z.literal(true) })])
export type DesktopTask = z.infer<typeof desktopTask>
const windowPlan = z
  .strictObject({
    kind: z.enum(['form', 'effect', 'keypad']),
    name: identifier,
    tools: desktopSelection,
    result: z
      .string()
      .regex(/^desktop_set_[a-z0-9_]{1,51}$/)
      .optional(),
  })
  .refine((p) =>
    p.kind === 'form'
      ? !!p.result && !p.tools.includes(p.result) && p.tools.length <= 4
      : !p.result &&
        (p.kind === 'effect' ? p.tools.length >= 2 && p.tools.length <= 3 : p.tools.length === 12),
  )
export type WindowPlan = z.infer<typeof windowPlan>
export const windowSuggestions = z.strictObject({
  approval: digest,
  menus: desktopMenus,
  plans: z
    .array(windowPlan)
    .min(1)
    .max(4)
    .refine((a) => new Set(a.map((p) => p.name)).size === a.length),
})
export type WindowSuggestions = z.infer<typeof windowSuggestions>

export const dialogItem = z.tuple([desktopLabel, desktopLabel]).refine(([heading, item]) => {
  const stem = item.replace(/(?:…|\.\.\.)$/u, '')
  return stem.length > 0 && stem !== item && !/›|…|\.\.\./u.test(heading + ' ' + stem)
})
export const blankDocumentMode = z.enum(['file', 'new'])
export function eligibleDialog([heading, item]: [string, string]) {
  return suitableForTrial(heading) && suitableForTrial(item.replace(/(?:…|\.\.\.)$/u, ''))
}

export type DesktopLaunch = {
  selectionText?: boolean
  blankDocument?: z.infer<typeof blankDocumentMode>
  openDialog?: z.infer<typeof dialogItem>
}

// Enforce the same single, closed startup option at authoring, creation and launch.
export function launchIssue(
  { selectionText, blankDocument, openDialog }: DesktopLaunch,
  image?: string,
  menus?: string[] | boolean,
) {
  const isolated = image && !menus
  if (
    openDialog !== undefined &&
    (!isolated ||
      selectionText ||
      blankDocument !== undefined ||
      !dialogItem.safeParse(openDialog).success ||
      !eligibleDialog(openDialog))
  )
    return 'DESKTOP_DIALOG_SCOPE'
  if (
    blankDocument !== undefined &&
    (!isolated || selectionText || !blankDocumentMode.safeParse(blankDocument).success)
  )
    return 'DESKTOP_BLANK_SCOPE'
  if (selectionText && !isolated) return 'DESKTOP_SELECTION_SCOPE'
}

export const desktopSource = z
  .strictObject({
    type: z.literal('desktop'),
    file: absolute,
    digest,
    linux: linuxRegistration.optional(),
    image: linuxImage.optional(),
    selectionText: z.literal(true).optional(),
    blankDocument: blankDocumentMode.optional(),
    openDialog: dialogItem.optional(),
    controls: z.array(z.string().trim().min(1).max(120)).max(64),
    approval: digest.optional(),
    selected: desktopSelection.optional(),
    menus: desktopMenus.optional(),
    trials: z.boolean(),
    learnText: z.literal(true).optional(),
    discoverText: z.literal(true).optional(),
    retainedFrom: digest.optional(),
    task: desktopTask.optional(),
    taskApproval: digest.optional(),
    operationApproval: digest.optional(),
    settingsApproval: digest.optional(),
    stepperApproval: digest.optional(),
    choiceApproval: digest.optional(),
    guardDocument: z.literal(true).optional(),
    discoverEffects: z.literal(true).optional(),
    suggestions: windowSuggestions.optional(),
    formResult: z
      .string()
      .regex(/^desktop_set_[a-z0-9_]{1,51}$/)
      .optional(),
  })
  .refine((s) => !s.linux?.launch || (s.image && s.blankDocument === 'file'))
  .refine(
    (s) =>
      (!s.selectionText && !s.blankDocument && !s.openDialog) ||
      (!launchIssue(s, s.image, s.menus) &&
        s.linux &&
        !s.controls.length &&
        !s.guardDocument &&
        !s.suggestions &&
        !s.formResult &&
        !s.discoverEffects &&
        !s.operationApproval &&
        !s.choiceApproval &&
        !s.stepperApproval &&
        !s.settingsApproval &&
        !s.taskApproval &&
        !s.learnText &&
        !s.discoverText &&
        !s.retainedFrom &&
        (s.trials
          ? s.approval &&
            s.selected?.length === (s.openDialog ? 2 : 1) &&
            s.task &&
            !('discover' in s.task) &&
            s.task.repeat &&
            s.task.training.every(
              ({ steps, output }) =>
                steps.length === s.selected!.length &&
                typeof steps[0] !== 'string' &&
                steps[0]?.tool === s.selected![0] &&
                (s.openDialog ? steps[1] === s.selected![1] : steps[0]?.value === output),
            )
          : !s.approval && !s.selected && !s.task)),
  )
  .refine(
    (s) =>
      !s.guardDocument ||
      (s.linux &&
        s.trials &&
        s.approval &&
        s.selected?.length === 1 &&
        !s.controls.length &&
        !s.menus &&
        !s.suggestions &&
        !s.formResult &&
        !s.operationApproval &&
        !s.settingsApproval &&
        !s.choiceApproval &&
        !s.stepperApproval &&
        !s.retainedFrom &&
        !s.discoverEffects &&
        !s.task &&
        !s.taskApproval &&
        !s.discoverText &&
        !s.learnText),
  )
  .refine(
    (s) =>
      (!s.settingsApproval && !s.stepperApproval && !s.choiceApproval) ||
      (s.trials &&
        s.approval &&
        s.selected &&
        [s.settingsApproval, s.stepperApproval, s.choiceApproval].filter(Boolean).length === 1 &&
        (s.stepperApproval || s.choiceApproval
          ? !s.retainedFrom &&
            s.selected.length >= 2 &&
            s.selected.length <= (s.choiceApproval ? 8 : 2) &&
            s.selected.every((n) => n.startsWith('desktop_press_'))
          : s.selected.length <= 8) &&
        !s.controls.length &&
        !s.menus &&
        !s.suggestions &&
        !s.operationApproval &&
        !s.formResult &&
        !s.discoverEffects &&
        !s.task &&
        !s.discoverText &&
        !s.learnText),
  )
  .refine(
    (s) =>
      !s.suggestions ||
      (s.trials &&
        s.approval &&
        s.selected &&
        s.selected.length <= 16 &&
        !s.controls.length &&
        !s.formResult &&
        !s.discoverEffects &&
        !s.task &&
        !s.operationApproval &&
        !s.learnText &&
        !s.discoverText),
  )
  .refine(
    (s) =>
      !s.formResult ||
      (s.trials &&
        s.approval &&
        s.selected &&
        s.selected.length <= 4 &&
        !s.selected.includes(s.formResult) &&
        !s.controls.length &&
        !s.menus &&
        !s.discoverEffects &&
        !s.operationApproval &&
        !s.task &&
        !s.discoverText &&
        !s.learnText),
  )
  .refine(
    (s) =>
      !s.discoverEffects ||
      (s.trials &&
        s.approval &&
        !s.controls.length &&
        s.selected &&
        s.selected.length >= 2 &&
        s.selected.length <= 6 &&
        !s.task &&
        !s.discoverText &&
        !s.learnText &&
        !s.operationApproval),
  )
  .refine(
    (s) =>
      !s.operationApproval ||
      (!s.task &&
        !s.learnText &&
        !s.retainedFrom &&
        s.trials &&
        s.approval &&
        !s.controls.length &&
        s.selected &&
        s.selected.length <= 16),
  )
  .refine((s) => !s.taskApproval || (s.task && 'discover' in s.task))
  .refine(
    (s) =>
      (!s.linux && !s.image) ||
      (!!s.linux &&
        s.controls.length === 0 &&
        (s.approval
          ? s.selected && s.trials && s.selected.length <= 16
          : !s.selected && !s.trials)),
  )
  .refine(
    (s) =>
      !s.learnText ||
      (s.trials &&
        s.approval &&
        s.menus?.length &&
        !s.controls.length &&
        (s.selected?.length === 2 || s.selected?.length === 3)),
  )
  .refine(
    (s) =>
      !s.discoverText ||
      (!s.learnText &&
        s.trials &&
        s.approval &&
        s.menus?.length &&
        !s.controls.length &&
        s.selected &&
        s.selected.length >= 2 &&
        s.selected.length <= 7),
  )
  .refine(
    (s) => !s.retainedFrom || s.discoverText === true || !!s.suggestions || !!s.settingsApproval,
  )
  .refine(
    (s) =>
      !s.task ||
      (!s.learnText &&
        !s.discoverText &&
        s.trials &&
        s.approval &&
        s.selected &&
        s.selected.length <= 16 &&
        !s.controls.length),
  )
export type DesktopSource = z.infer<typeof desktopSource>
export const nativeSource = z.strictObject({ type: z.literal('native'), file: absolute, digest })
export type NativeSource = z.infer<typeof nativeSource>
const dependency = z.strictObject({ directory: absolute, pin: digest })
const witness = z.strictObject({
  digest,
  traceSha256: digest,
  inputSha256: digest,
  handoffSha256: digest,
  outputSha256: digest,
})
const stateSetter = z.string().regex(/^desktop_(?:set|select)_[a-z0-9_]{1,48}$/)
// Preserve explicit compatibility boundaries. Launches always use the current engine.
export const priorDraftEngines = [
  '0.66.0',
  '0.67.0',
  '0.68.0',
  '0.69.0',
  '0.70.0',
  '0.71.0',
  '0.72.0',
  '0.73.0',
  '0.74.0',
  '0.75.0',
  '0.76.0',
  '0.77.0',
  '0.78.0',
  '0.79.0',
] as const
export const priorGuardedEngines = ['0.63.0', '0.64.0', '0.65.0', ...priorDraftEngines] as const
export const priorStateEngines = ['0.60.0', '0.61.0', '0.62.0', ...priorGuardedEngines] as const
export const statePlan = z
  .strictObject({
    start: digest,
    blank: digest,
    prior: z
      .strictObject({
        engine: z.enum(priorStateEngines),
        pin: digest,
        withPin: digest,
      })
      .optional(),
    discovery: z
      .strictObject({ approval: digest, projection: z.enum(['labels', 'text']) })
      .optional(),
    fields: z
      .array(z.strictObject({ tool: stateSetter, parameter: identifier }))
      .min(1)
      .max(8),
    read: stateSetter.optional(),
  })
  .refine(
    ({ fields, read, discovery, prior }) =>
      (!discovery || (!read && !prior)) &&
      new Set(fields.map((f) => f.tool)).size === fields.length &&
      new Set(fields.map((f) => f.parameter)).size === fields.length &&
      (!read || (fields.length === 1 && read === fields[0]!.tool)),
  )
export const chainSource = z.strictObject({
  type: z.literal('chain'),
  image: linuxImage.optional(),
  withImage: linuxImage.optional(),
  first: dependency,
  second: dependency,
  plan: z
    .strictObject({
      name: identifier,
      mode: z.enum(['text', 'task', 'state']),
      state: statePlan.optional(),
      document: z.strictObject({ blank: digest, approval: digest }).optional(),
      transform: z.strictObject({ approval: digest }).optional(),
      first: identifier,
      second: identifier,
      target: z
        .strictObject({
          field: identifier,
          parameters: z.record(identifier, identifier).refine((p) => Object.keys(p).length <= 2),
        })
        .optional(),
    })
    .refine((p) => {
      if (p.transform)
        return (
          p.mode !== 'state' &&
          !p.state &&
          !p.target &&
          !p.document &&
          /^desktop_(?!set_)/.test(p.second)
        )
      if (p.document)
        return p.mode !== 'state' && !p.state && !p.target && /^desktop_set_/.test(p.second)
      return p.mode === 'state'
        ? !!p.state &&
            p.first === p.state.fields[0]?.tool &&
            !p.target &&
            /^desktop_set_/.test(p.second)
        : p.state === undefined
    }),
  demo: witness,
  check: witness,
})
export type ChainSource = z.infer<typeof chainSource>
export const source = z.discriminatedUnion('type', [
  chainSource,
  nativeSource,
  desktopSource,
  z.strictObject({ type: z.literal('code'), file: absolute, digest }),
  z.strictObject({
    type: z.literal('url'),
    url: z.union([
      endpoint,
      z
        .string()
        .max(320)
        .refine(
          (url) =>
            endpoint.safeParse(url.replace(/\.html?$/, '')).success &&
            /\/[a-zA-Z0-9_-]+\.html?$/.test(url),
        ),
    ]),
  }),
  z
    .strictObject({
      type: z.literal('page'),
      file: absolute,
      assets: z.array(asset).max(32),
      pages: pageList.optional(),
      digest,
    })
    .refine(({ file, pages }) => !pages || distinctPages(file, pages)),
])
export type Source = z.infer<typeof source>
export async function readCode(file: string) {
  const bytes = await regular(file, 16384)
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (!text.length || text.length > 4096 || /[\r\0]/.test(text)) throw new Error('LIVE_TEXT')
  return { text, digest: hash(bytes) }
}
async function readPage(file: string, assets: string[], pages: string[] = []) {
  if (pages.length && (!pageList.safeParse(pages).success || !distinctPages(file, pages)))
    throw new Error('LIVE_PAGES')
  if (!file.endsWith('.html') || new Set(assets).size !== assets.length || assets.length > 32)
    throw new Error('LIVE_ASSETS')
  const directory = dirname(file)
  const root = await realpath(directory).catch(() => {
    throw new Error('LIVE_FILE')
  })
  if (pages.length && (await lstat(directory)).isSymbolicLink()) throw new Error('LIVE_PAGES')
  // Bind each declared path and its bytes. Requests never access the disk.
  const seen = pages.length ? new Set<string>() : undefined
  const start = pages.length ? '/' + basename(file) : '/'
  const files = new Map([[start, await regular(join(root, basename(file)), 512 * 1024, seen)]])
  async function load(name: string, limit: number, error: string) {
    const path = join(root, name)
    if ((await realpath(path).catch(() => undefined)) !== path) throw new Error(error)
    const bytes = await regular(path, limit, seen)
    if ((await realpath(path).catch(() => undefined)) !== path) throw new Error(error)
    files.set('/' + name, bytes)
    return bytes.length
  }
  let html = 0
  for (const name of pages) {
    html += await load(name, 512 * 1024, 'LIVE_PAGES')
    if (html > 4 * 1024 * 1024) throw new Error('LIVE_PAGES')
  }
  let total = 0
  for (const name of assets) {
    if (!asset.safeParse(name).success) throw new Error('LIVE_ASSETS')
    total += await load(name, 2 * 1024 * 1024, 'LIVE_ASSETS')
    if (total > 6 * 1024 * 1024) throw new Error('LIVE_ASSETS')
  }
  return { files, start, digest: hash(JSON.stringify([...files].map(([k, v]) => [k, hash(v)]))) }
}
export async function getSource(
  family: 'code' | 'web' | 'explore',
  value: string,
  assets: string[] = [],
  pages: string[] = [],
): Promise<Source> {
  if (
    !Array.isArray(pages) ||
    pages.length > 12 ||
    (pages.length && (family !== 'explore' || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(value)))
  )
    throw new Error('LIVE_PAGES')
  const file = resolve(value)
  if (family === 'code') {
    if (assets.length) throw new Error('LIVE_ASSETS')
    return source.parse({ type: 'code', file, digest: (await readCode(file)).digest })
  }
  if (value.startsWith('http://')) {
    if (assets.length) throw new Error('LIVE_ASSETS')
    return source.parse({
      type: 'url',
      url: /^http:\/\/127\.0\.0\.1:\d+$/.test(value) ? value + '/' : value,
    })
  }
  const list = assets.slice().sort()
  const additional = pages.slice().sort()
  return source.parse({
    type: 'page',
    file,
    assets: list,
    ...(additional.length ? { pages: additional } : {}),
    digest: (await readPage(file, list, additional)).digest,
  })
}

// Mount only reviewed public files for the short capture, then close the
// listener. The private browser context works exclusively on its own copy.
export async function mounted<T>(
  s: Extract<Source, { type: 'page' }>,
  fn: (url: string) => Promise<T>,
) {
  const { files, digest, start } = await readPage(s.file, s.assets, s.pages)
  if (digest !== s.digest) throw new Error('LIVE_CHANGED')
  const server = createServer((req, res) => {
    const name = req.url ?? ''
    const bytes = files.get(name)
    if (!bytes || req.method !== 'GET') return res.writeHead(404).end()
    res.setHeader(
      'Content-Type',
      name === '/' || name.endsWith('.html')
        ? 'text/html; charset=utf-8'
        : name.endsWith('.js')
          ? 'text/javascript'
          : 'text/css',
    )
    res.end(bytes)
  })
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('LIVE_MOUNT')
    return await fn('http://127.0.0.1:' + address.port + start)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}
