import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { crc32, inflateSync } from 'node:zlib'
import { z } from 'zod'
import { parseJson } from '../strict-json.js'

export const digest = (v: string | Buffer) => createHash('sha256').update(v).digest('hex')
const MiB = 1024 * 1024
const manifest = z.strictObject({
  version: z.literal(1),
  items: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,62}$/),
        file: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,120}\.png$/),
      }),
    )
    .min(1)
    .max(64),
})

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('RASTER_IMAGE')
}

// Accept only single-frame, 8-bit PNGs without metadata. Bound both compressed
// input and decoded scanlines before any native reader sees the file.
export function validatePNG(bytes: Buffer) {
  check(bytes.length <= 4 * MiB && bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a')
  let width = 0,
    height = 0,
    stride = 0,
    pos = 8
  const data: Buffer[] = []
  for (let i = 0; i < 8192 && pos + 12 <= bytes.length; i++) {
    const len = bytes.readUInt32BE(pos)
    const end = pos + 8 + len
    check(
      end + 4 <= bytes.length && crc32(bytes.subarray(pos + 4, end)) === bytes.readUInt32BE(end),
    )
    const type = bytes.toString('latin1', pos + 4, pos + 8)
    const b = bytes.subarray(pos + 8, end)
    pos = end + 4
    if (i === 0) {
      check(type === 'IHDR' && len === 13)
      width = b.readUInt32BE(0)
      height = b.readUInt32BE(4)
      const channels = [1, 0, 3, 0, 2, 0, 4][b[9]!]
      check(width > 0 && width <= 4096 && height > 0 && height <= 4096 && width * height <= 4194304)
      check(channels && b[8] === 8 && !b[10] && !b[11] && !b[12])
      stride = 1 + channels * width
    } else if (type === 'IDAT') {
      data.push(b)
    } else {
      check(type === 'IEND' && !len && pos === bytes.length && data.length)
      const input = Buffer.concat(data)
      try {
        const expected = height * stride
        const { buffer, engine } = inflateSync(input, {
          maxOutputLength: expected,
          info: true,
        }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } }
        check(engine.bytesWritten === input.length && buffer.length === expected)
        for (let k = 0; k < expected; k += stride) check(buffer[k]! <= 4)
      } catch {
        throw new Error('RASTER_IMAGE')
      }
      return { width, height }
    }
  }
  throw new Error('RASTER_IMAGE')
}

export async function bounded(file: string, limit: number) {
  const before = await lstat(file)
  check(before.isFile() && before.size > 0 && before.size <= limit)
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const current = await handle.stat()
    check(
      current.isFile() &&
        current.dev === before.dev &&
        current.ino === before.ino &&
        current.size === before.size,
    )
    const b = Buffer.alloc(current.size + 1)
    let pos = 0
    while (pos < b.length) {
      const { bytesRead } = await handle.read(b, pos, b.length - pos, pos)
      if (!bytesRead) break
      pos += bytesRead
    }
    check(pos === current.size && (await handle.stat()).ctimeMs === current.ctimeMs)
    return b.subarray(0, pos)
  } finally {
    await handle.close()
  }
}

export type Picture = { file: string; bytes: Buffer; width: number; height: number }
export type Collection = { file: string; sourceDigest: string; items: Map<string, Picture> }

export async function snapshot(path: string): Promise<Collection> {
  try {
    const file = resolve(path)
    const list = manifest.parse(parseJson(await bounded(file, 32768)))
    const items = new Map<string, Picture>()
    const seen = new Set<string>()
    const records: string[][] = []
    let remaining = 32 * MiB
    for (const item of list.items) {
      const path = join(dirname(file), item.file)
      const bytes = await bounded(path, Math.min(remaining, 4 * MiB))
      remaining -= bytes.length
      const hash = digest(bytes)
      for (const key of [
        'id:' + item.id.toLowerCase(),
        'file:' + item.file.toLowerCase(),
        'data:' + hash,
      ]) {
        check(!seen.has(key))
        seen.add(key)
      }
      items.set(item.id, { file: path, bytes, ...validatePNG(bytes) })
      records.push([item.id, hash])
    }
    return { file, sourceDigest: digest(JSON.stringify(['png-v1', records.sort()])), items }
  } catch {
    throw new Error('RASTER_COLLECTION: check manifest, unique IDs, files and PNG format')
  }
}

export async function loadCollections(files: string[]) {
  const images = new Map<string, Collection>()
  let total = 0
  if (files.length > 8) throw new Error('RASTER_GRANT_LIMIT')
  for (const file of files) {
    const c = await snapshot(file)
    for (const item of c.items.values()) total += item.bytes.length
    if (total > 64 * MiB || images.has(c.sourceDigest)) throw new Error('RASTER_GRANT_INVALID')
    images.set(c.sourceDigest, c)
  }
  return images
}
