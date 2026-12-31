import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import type { BrowserContext } from 'playwright-core'
import { z } from 'zod'
import { parseJson } from '../strict-json.js'
import { hash, regular } from './local.js'
import { requireWeb, WebFailure, type Board } from './web-page.js'

// Only an isolated file-based app can opt in. Do not accept a browser
// profile, a caller-provided origin or a path from an MCP tool argument.
const maxBytes = 2 * 1024 * 1024
const name = z.string().max(512)
const record = z.strictObject({
  key: z.union([z.string(), z.number()]).optional(),
  value: z.json(),
})
const store = z.strictObject({
  name,
  autoIncrement: z.boolean(),
  keyPath: name.optional(),
  indexes: z
    .array(z.strictObject({ name, keyPath: name, unique: z.boolean(), multiEntry: z.boolean() }))
    .max(64),
  records: z.array(record).max(4096),
})
const database = z.strictObject({
  name,
  version: z.number().int().positive(),
  stores: z.array(store).max(64),
})
const content = z.strictObject({
  localStorage: z.array(z.strictObject({ name, value: z.string() })).max(4096),
  indexedDB: z.array(database).max(32),
})
type Content = z.infer<typeof content>
const format = z.strictObject({
  version: z.literal(1),
  pin: z.string().regex(/^[0-9a-f]{64}$/),
  revision: z.number().int().nonnegative(),
  data: content.nullable(),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
})
type Revision = z.infer<typeof format>
function revision(pin: string, n: number, data: Content | null): Revision {
  const value = { version: 1 as const, pin, revision: n, data }
  return { ...value, digest: hash(JSON.stringify(value)) }
}
const file = (dir: string) => join(dir, 'data.json')
async function write(dir: string, state: Revision) {
  const bytes = Buffer.from(JSON.stringify(state) + '\n')
  requireWeb(bytes.length <= maxBytes, 'DATA_SIZE')
  await writeFile(file(dir), bytes, { mode: 0o600, flag: 'wx' })
}
export function initializeData(dir: string, pin: string) {
  return write(dir, revision(pin, 0, null))
}

async function read(dir: string, pin: string): Promise<Revision> {
  try {
    const state = format.parse(parseJson(await regular(file(dir), maxBytes)))
    const next = revision(pin, state.revision, state.data)
    if (
      state.pin === pin &&
      state.digest === next.digest &&
      (state.revision === 0) === (state.data === null)
    )
      return next
  } catch {}
  throw new WebFailure('LIVE_WEB_DATA_INVALID')
}

// Chromium may enumerate storage entries in a different order after
// reopening. Object stores are ordered by key; preserve their record order.
function byName(a: { name: string }, b: { name: string }) {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}
export async function storageSample(b: Board) {
  await b.check()
  try {
    return await collect(b.page.context(), b.page.url())
  } catch {
    throw new WebFailure('LIVE_WEB_DATA_UNSUPPORTED')
  }
}

export async function verifyStorage(b: Board, baseline: Content | undefined) {
  requireWeb(isDeepStrictEqual(await storageSample(b), baseline), 'DOCUMENT_DATA')
  await wait(100)
  requireWeb(isDeepStrictEqual(await storageSample(b), baseline), 'DOCUMENT_DATA')
  await b.check()
}

async function collect(ctx: BrowserContext, url: string) {
  const { origins } = await ctx.storageState({ indexedDB: true })
  const origin = origins[0] as ((typeof origins)[number] & { indexedDB?: unknown }) | undefined
  requireWeb(
    origins.length <= 1 && (!origin || origin.origin === new URL(url).origin),
    'DATA_ORIGIN',
  )
  // Never retain the browser's state object. Only these two application
  // data stores are supported, and IndexedDB must contain plain JSON data.
  const raw = Buffer.from(
    JSON.stringify({
      localStorage: origin?.localStorage ?? [],
      indexedDB: origin?.indexedDB ?? [],
    }),
  )
  requireWeb(raw.length <= maxBytes, 'DATA_SIZE')
  const data = content.parse(parseJson(raw))
  data.localStorage.sort(byName)
  data.indexedDB.sort(byName)
  for (const db of data.indexedDB) {
    db.stores.sort(byName)
    for (const table of db.stores) table.indexes.sort(byName)
  }
  return data
}

export class WebData {
  private failed = false
  private baseline?: Content
  private constructor(
    private dir: string,
    private current: Revision,
  ) {}
  static async open(dir: string, pin: string) {
    return new WebData(dir, await read(dir, pin))
  }
  get loaded() {
    return this.current.data !== null
  }
  get revision() {
    return this.current.revision
  }

  async check() {
    requireWeb(!this.failed, 'DATA_CLOSED')
    if ((await read(this.dir, this.current.pin)).digest !== this.current.digest) {
      this.failed = true
      throw new WebFailure('LIVE_WEB_DATA_CONFLICT')
    }
  }

  // Restore only this service's own data, before the page runs. Each
  // offline mount has a fresh loopback origin. No source URL is deserialized.
  async restore(ctx: BrowserContext, url: string) {
    const data = this.current.data
    if (!data) return
    try {
      await ctx.setStorageState({
        cookies: [],
        origins: [{ origin: new URL(url).origin, ...data }],
      })
      requireWeb(isDeepStrictEqual(data, await collect(ctx, url)), 'DATA_RESTORE')
    } catch {
      throw new WebFailure('LIVE_WEB_DATA_RESTORE')
    }
  }

  async observe(b: Board) {
    try {
      this.baseline = await collect(b.page.context(), b.page.url())
      await b.check()
    } catch {
      throw new WebFailure('LIVE_WEB_DATA_UNSUPPORTED')
    }
  }

  private async commit(data: Content) {
    // Hold an exclusive reservation for the disk commit only. Two models
    // can read concurrently; a stale one can never replace the winner.
    const lock = join(this.dir, '.data-writing')
    await mkdir(lock, { mode: 0o700 }).catch(() => {
      throw new WebFailure('LIVE_WEB_DATA_BUSY')
    })
    try {
      await this.check()
      const next = revision(this.current.pin, this.current.revision + 1, data)
      await write(lock, next)
      await rename(file(lock), file(this.dir))
      this.current = next
      this.baseline = data
    } finally {
      await rm(lock, { recursive: true, force: true }).catch(() => {})
    }
  }

  async verifyUnchanged(b: Board) {
    await this.check()
    await verifyStorage(b, this.baseline)
    await this.check()
  }

  async capture(b: Board): Promise<boolean> {
    try {
      await b.check()
      const capture = () => collect(b.page.context(), b.page.url())
      const data = await capture()
      await wait(80)
      requireWeb(isDeepStrictEqual(data, await capture()), 'DATA_UNSTABLE')
      await b.check()
      if (isDeepStrictEqual(data, this.baseline)) {
        await this.check()
        return false
      }
      await this.commit(data)
      return true
    } catch (e) {
      // The tab may have changed. It must never be reused to retry a
      // write or to present the uncommitted data as a saved result.
      this.failed = true
      if (e instanceof WebFailure) throw e
      throw new WebFailure('LIVE_WEB_DATA_SAVE')
    }
  }
}
