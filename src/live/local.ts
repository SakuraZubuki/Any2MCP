import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { dirname, resolve, join } from 'node:path'
import { z } from 'zod'
import { endpoint, digest } from '../generate/project.js'
import { parseJson } from '../strict-json.js'

export const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex')
export async function regular(file: string, limit: number) {
  const f = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch(() => {
    throw new Error('LIVE_FILE')
  })
  try {
    const info = await f.stat()
    if (!info.isFile() || info.size < 1 || info.size > limit) throw new Error('LIVE_FILE')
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
export const desktopSource = z.strictObject({
  type: z.literal('desktop'),
  file: absolute,
  digest,
  controls: z.array(z.string().trim().min(1).max(120)).max(64),
  approval: digest.optional(),
  trials: z.boolean(),
})
export type DesktopSource = z.infer<typeof desktopSource>
export const source = z.discriminatedUnion('type', [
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
  z.strictObject({
    type: z.literal('page'),
    file: absolute,
    assets: z.array(asset).max(32),
    digest,
  }),
])
export type Source = z.infer<typeof source>
export async function readCode(file: string) {
  const bytes = await regular(file, 16384)
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (!text.length || text.length > 4096 || /[\r\0]/.test(text)) throw new Error('LIVE_TEXT')
  return { text, digest: hash(bytes) }
}
async function readPage(file: string, assets: string[]) {
  if (!file.endsWith('.html') || new Set(assets).size !== assets.length || assets.length > 32)
    throw new Error('LIVE_ASSETS')
  const files = new Map([['/', await regular(file, 512 * 1024)]])
  const root = await realpath(dirname(file))
  let total = 0
  for (const name of assets) {
    if (!asset.safeParse(name).success) throw new Error('LIVE_ASSETS')
    const path = join(root, name)
    if ((await realpath(path)) !== path) throw new Error('LIVE_ASSETS')
    const bytes = await regular(path, 2 * 1024 * 1024)
    total += bytes.length
    if (total > 6 * 1024 * 1024) throw new Error('LIVE_ASSETS')
    files.set('/' + name, bytes)
  }
  return { files, digest: hash(JSON.stringify([...files].map(([k, v]) => [k, hash(v)]))) }
}
export async function getSource(
  family: 'code' | 'web',
  value: string,
  assets: string[] = [],
): Promise<Source> {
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
  return source.parse({
    type: 'page',
    file,
    assets: list,
    digest: (await readPage(file, list)).digest,
  })
}

// Mount only reviewed public files for the short capture, then close the
// listener. The private browser context works exclusively on its own copy.
export async function mounted<T>(
  s: Extract<Source, { type: 'page' }>,
  fn: (url: string) => Promise<T>,
) {
  const { files, digest } = await readPage(s.file, s.assets)
  if (digest !== s.digest) throw new Error('LIVE_CHANGED')
  const server = createServer((req, res) => {
    const name = req.url ?? ''
    const bytes = files.get(name)
    if (!bytes || req.method !== 'GET') return res.writeHead(404).end()
    res.setHeader(
      'Content-Type',
      name === '/'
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
    return await fn('http://127.0.0.1:' + address.port + '/')
  } finally {
    server.closeAllConnections()
    server.close()
  }
}
