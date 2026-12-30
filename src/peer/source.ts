import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { PeerError } from './contract.js'

export type PeerSource = Readonly<{ file: string; sourceDigest: string }>
export const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
export async function snapshot(path: string) {
  try {
    const file = resolve(path)
    if (extname(file) !== '.mjs') throw new Error()
    const before = await lstat(file)
    if (!before.isFile() || !before.size || before.size > 256 * 1024) throw new Error()
    const handle = await open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    try {
      const bytes = Buffer.alloc(before.size + 1)
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
      const current = await handle.stat()
      if (
        bytesRead !== before.size ||
        !current.isFile() ||
        current.dev !== before.dev ||
        current.ino !== before.ino ||
        current.size !== before.size ||
        current.ctimeMs !== before.ctimeMs
      )
        throw new Error()
      const data = bytes.subarray(0, bytesRead)
      if (new TextDecoder('utf-8', { fatal: true }).decode(data).includes('\0')) throw new Error()
      return { data, source: Object.freeze({ file, sourceDigest: hash(data) }) }
    } finally {
      await handle.close()
    }
  } catch {
    throw new PeerError('SOURCE')
  }
}
export async function checkSource(approved: PeerSource) {
  const current = await snapshot(approved.file).catch(() => null)
  if (!current || current.source.sourceDigest !== approved.sourceDigest)
    throw new PeerError('CHANGED')
  return current.data
}
// A grant resolves to bytes, never to an executable command. Do not start a peer at approval time.
export async function loadPeerSources(paths: string[] = []): Promise<Map<string, PeerSource>> {
  const map = new Map<string, PeerSource>()
  for (const path of paths) {
    const { source } = await snapshot(path)
    if (map.has(source.sourceDigest)) throw new PeerError('DUPLICATE_SOURCE')
    map.set(source.sourceDigest, source)
  }
  return map
}
