import { constants } from 'node:fs'
import { open, readFile } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import { Worker } from 'node:worker_threads'
import { value, hash } from './contract.js'
import type { Value } from './parse.js'

export type JsdocSource = Readonly<{ file: string; sourceDigest: string }>
export type Invocation = { method: string; args: Value[] }
const workerUrl = new URL('./worker.js', import.meta.url)
export async function engineDigest() {
  return hash(await readFile(workerUrl))
}
export async function snapshot(path: string) {
  try {
    const file = resolve(path)
    if (!['.js', '.cjs'].includes(extname(file))) throw new Error()
    const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const before = await fd.stat()
      if (!before.isFile() || !before.size || before.size > 1024 * 1024) throw new Error()
      const bytes = Buffer.alloc(before.size + 1)
      const { bytesRead } = await fd.read(bytes, 0, bytes.length, 0)
      const after = await fd.stat()
      if (
        bytesRead !== before.size ||
        after.size !== before.size ||
        after.ctimeMs !== before.ctimeMs
      )
        throw new Error()
      const data = bytes.subarray(0, bytesRead)
      const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data)
      if (source.includes('\0')) throw new Error()
      return { source, grant: Object.freeze({ file, sourceDigest: hash(data) }) }
    } finally {
      await fd.close()
    }
  } catch {
    throw new Error('JSDOC_SOURCE')
  }
}
export async function checkSource(grant: JsdocSource) {
  const current = await snapshot(grant.file).catch(() => undefined)
  if (!current || current.grant.sourceDigest !== grant.sourceDigest)
    throw new Error('JSDOC_CHANGED')
  return current.source
}
export async function loadJsdocSources(paths: string[] = []) {
  const map = new Map<string, JsdocSource>()
  for (const path of paths) {
    const { grant } = await snapshot(path)
    if (map.has(grant.sourceDigest)) throw new Error('JSDOC_DUPLICATE_SOURCE')
    map.set(grant.sourceDigest, grant)
  }
  return map
}

let active = 0
export async function execute(source: string, calls: Invocation[]) {
  if (!calls.length || calls.length > 256) throw new Error('JSDOC_LIMIT')
  if (active >= 4) throw new Error('JSDOC_BUSY')
  const worker = new Worker(workerUrl, {
    workerData: { source, calls },
    execArgv: [],
    env: {},
    resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 12, stackSizeMb: 3 },
  })
  active++
  try {
    return await new Promise<Value[]>((accept, reject) => {
      const timer = setTimeout(
        () => reject(new Error('JSDOC_TIMEOUT')),
        Math.min(12000, 2000 + calls.length * 100),
      )
      const fail = () => {
        clearTimeout(timer)
        reject(new Error('JSDOC_EXECUTION'))
      }
      worker.once('error', fail)
      worker.once('exit', fail)
      worker.once('message', (results: unknown) => {
        clearTimeout(timer)
        if (
          !Array.isArray(results) ||
          results.length !== calls.length ||
          results.some((v) => !value.safeParse(v).success)
        )
          return fail()
        accept(results)
      })
    })
  } finally {
    try {
      await worker.terminate()
    } finally {
      active--
    }
  }
}
