import { isDeepStrictEqual as equal } from 'node:util'
import { z } from 'zod'
import { launch } from '../browser.js'
import type { LiveApp, LiveTool } from './types.js'
import type { WebData } from './web-data.js'
import { address, board, digest, requireWeb, snapshot, WebFailure, type Board } from './web-page.js'
import {
  discover,
  filtered,
  initial,
  insert,
  observe,
  restored,
  select,
  toggle,
  views,
  type Item,
  type View,
} from './web-controls.js'

const title = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[^\r\n\u2028\u2029]+$/)
  .refine(
    (v) =>
      v.trim() === v &&
      !/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(v) &&
      Buffer.from(v).toString() === v,
  )
const mode = z.enum(views)
const specs = [
  [
    'web_read',
    'Read the visible tasks and current filter. activeCount is the number of unfinished tasks visible and completedCount is the number finished.',
    {},
  ],
  [
    'web_add',
    'Create ONE task per call. text is a unique single-line title without line breaks. Returns all items.',
    { text: title },
  ],
  ['web_complete', 'Check one task by exact title. Returns to the all view.', { text: title }],
  ['web_reopen', 'Uncheck one task by exact title. Returns to the all view.', { text: title }],
  [
    'web_filter',
    'Show all, active or completed tasks using the app’s own controls.',
    { view: mode },
  ],
] as const

function safe(error: unknown): never {
  if (error instanceof WebFailure) throw error
  throw new WebFailure('LIVE_WEB_PAGE')
}

type Profile = Awaited<ReturnType<typeof discover>>
async function session(
  b: Board,
  profile: Profile,
  identity: Record<string, unknown>,
  closeBrowser: () => Promise<void>,
  workspace?: WebData,
) {
  let all: Item[] = []
  if (workspace?.loaded) {
    requireWeb(profile.layouts, 'CHANGED')
    all = await restored(b, profile, profile.layouts)
    requireWeb(
      all.every((item) => title.safeParse(item.text).success),
      'TEXT',
    )
    requireWeb(new Set(all.map((item) => item.text)).size === all.length, 'DUPLICATE')
  }
  if (!all.length) requireWeb((await initial(b)).domDigest === profile.domDigest, 'CHANGED')
  let view: View = 'all'
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await closeBrowser()
  }

  // Serialize read/modify/read sequences. A partial or unexpected UI update
  // closes the session instead of making the next command act on stale data.
  let tail: Promise<void> = Promise.resolve()
  function exclusive<T>(work: () => Promise<T>) {
    const result = tail.then(async () => {
      requireWeb(!closed, 'CLOSED')
      let timeout: NodeJS.Timeout | undefined
      try {
        return await Promise.race([
          work(),
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new WebFailure('LIVE_WEB_TIMEOUT')), 10000)
          }),
        ])
      } catch (e) {
        if (!(
          e instanceof WebFailure &&
          ['LIVE_WEB_DUPLICATE', 'LIVE_WEB_MISSING', 'LIVE_WEB_LIMIT', 'LIVE_WEB_EMPTY'].includes(
            e.message,
          )
        ))
          await close()
        safe(e)
      } finally {
        clearTimeout(timeout)
      }
    })
    tail = result.then(
      () => {},
      () => {},
    )
    return result
  }

  // 'all' records the postconditions to verify, not the source of tool
  // answers. Return the text and check states actually observed in the UI.
  async function read() {
    const expected = filtered(all, view)
    const { items } = await observe(b, profile.rowShape, (data) => equal(data, expected))
    const completedCount = items.filter((i) => i.completed).length
    return {
      view,
      count: items.length,
      activeCount: items.length - completedCount,
      completedCount,
      items,
    }
  }
  async function show(target: View) {
    if (target !== view) {
      requireWeb(all.length, 'EMPTY')
      await select(b, profile, target)
      view = target
    }
    return read()
  }

  const tools: LiveTool[] = specs
    .filter(([name]) => name !== 'web_filter' || profile.filters)
    .map(([name, description, inputSchema]) => ({
      name,
      description,
      inputSchema,
      mutates: name !== 'web_read',
      async run(input) {
        const parsed = z.strictObject(inputSchema).safeParse(input)
        requireWeb(parsed.success, 'INPUT')
        const args = parsed.data as { text?: string; view?: View }
        return exclusive(async () => {
          const current = await read()
          if (name === 'web_read') return current
          if (name === 'web_filter') return show(args.view!)
          const text = args.text!
          const item = all.find((i) => i.text === text)
          if (name === 'web_add') {
            requireWeb(!item, 'DUPLICATE')
            requireWeb(all.length < 100, 'LIMIT')
            if (view !== 'all') await show('all')
            await insert(b, profile.add, text)
            const added = { text, completed: false }
            all = profile.prepend ? [added, ...all] : [...all, added]
          } else {
            requireWeb(item, 'MISSING')
            if (view !== 'all') await show('all')
            const completed = name === 'web_complete'
            if (item.completed !== completed) {
              await toggle(b, profile.rowShape, text)
              item.completed = completed
            }
          }
          return read()
        })
      },
    }))
  const screenshot = () =>
    exclusive(async () => {
      await read()
      const image = await b.page.screenshot({ type: 'png', fullPage: false, timeout: 3000 })
      await b.check()
      return image
    })
  const saveData = workspace ? () => workspace.capture(b) : undefined
  return { identity, tools, close, screenshot, saveData }
}

export async function openWeb(
  url: string,
  visible: boolean,
  expectedIdentity?: Record<string, unknown>,
  workspace?: WebData,
): Promise<LiveApp> {
  const target = address(url)
  let browser = await launch().catch(safe)
  const close = () => browser.close().catch(() => {})
  const watchdog = setTimeout(() => {
    void close()
  }, 45000)
  try {
    const source = await snapshot(browser, target)
    // Compare fetched bytes before running any application JavaScript.
    if (expectedIdentity)
      requireWeb(expectedIdentity.resourceDigest === source.resourceDigest, 'CHANGED')
    const { layouts, ...profile } = await discover(browser, source, workspace?.loaded)
    const identity = {
      resourceDigest: source.resourceDigest,
      domDigest: profile.domDigest,
      actionDigest: digest(profile),
      actions: specs
        .map(([name]) => name)
        .filter((name) => name !== 'web_filter' || profile.filters),
    }
    if (expectedIdentity) requireWeb(equal(identity, expectedIdentity), 'CHANGED')
    if (visible) {
      await close()
      browser = await launch(false)
    }
    const b = await board(browser, source, workspace)
    return await session(b, { ...profile, layouts }, identity, close, workspace)
  } catch (e) {
    await close()
    safe(e)
  } finally {
    clearTimeout(watchdog)
  }
}
