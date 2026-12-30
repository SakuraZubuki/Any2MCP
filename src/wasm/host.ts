import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { inspect } from './format.js'

export const hash = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')
export type WasmSource = Readonly<{ file: string; sourceDigest: string }>
export type Request = { name: string; args: number[] }
type Snapshot = { bytes: Uint8Array; functions: ReturnType<typeof inspect>; sourceDigest: string }

async function readModule(file: string) {
  try {
    if (extname(file) !== '.wasm') throw new Error()
    const handle = await open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    try {
      const info = await handle.stat()
      if (!info.isFile() || info.size < 8 || info.size > 16384) throw new Error()
      const bytes = new Uint8Array(info.size + 1)
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
      if (bytesRead !== info.size) throw new Error()
      return bytes.subarray(0, bytesRead)
    } finally {
      await handle.close()
    }
  } catch {
    throw new Error('WASM_SOURCE')
  }
}

export async function snapshot(file: string): Promise<Snapshot> {
  const bytes = await readModule(file)
  return { bytes, sourceDigest: hash(bytes), functions: inspect(bytes) }
}

// Resolving grants must not instantiate modules. Fingerprints preserve the caller's order.
export async function loadWasmSources(paths: string[]) {
  const grants = new Map<string, WasmSource>()
  for (const value of paths) {
    const file = resolve(value)
    const { sourceDigest } = await snapshot(file)
    if (grants.has(sourceDigest)) throw new Error('DUPLICATE_WASM_SOURCE')
    grants.set(sourceDigest, Object.freeze({ file, sourceDigest }))
  }
  return grants
}

let active = 0
export async function batch(
  { bytes, functions }: Snapshot,
  calls: Request[],
): Promise<(number | null)[]> {
  if (!calls.length || calls.length > 504) throw new Error('WASM_LIMIT')
  if (active >= 4) throw new Error('WASM_BUSY')
  const worker = new Worker(new URL('./worker.js', import.meta.url), {
    workerData: { bytes, functions, calls },
    env: {},
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 24, maxYoungGenerationSizeMb: 4, stackSizeMb: 2 },
  })
  active++
  try {
    return await new Promise<(number | null)[]>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WASM_TIMEOUT')), 2000)
      const fail = () => {
        clearTimeout(timer)
        reject(new Error('WASM_EXECUTION'))
      }
      worker.once('error', fail)
      worker.once('exit', fail)
      worker.once('message', (data: unknown) => {
        clearTimeout(timer)
        if (
          !Array.isArray(data) ||
          data.length !== calls.length ||
          !data.every((v) => v === null || Number.isInteger(v))
        )
          return fail()
        resolve(data)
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
