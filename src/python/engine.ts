import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, lstat, mkdtemp, open, realpath, rm } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { extname, join, resolve } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { identifier } from '../primitives.js'
import { accepts, digest, text } from './contract.js'
import { worker } from './engine-worker.js'

const kind = z.enum(['str', 'int', 'float', 'bool'])
export type Kind = z.infer<typeof kind>
const method = z.strictObject({
  name: identifier,
  parameters: z
    .array(z.strictObject({ name: identifier, type: kind }))
    .min(1)
    .max(3),
  line: z.int().min(0).max(65536),
})
export type Method = z.infer<typeof method>
const metadata = z.strictObject({
  sourceDigest: digest,
  bridgeDigest: digest,
  version: z.string().regex(/^\d{1,3}\.\d{1,3}\.\d{1,3}$/),
  methods: z.array(method).max(64),
})
const source = metadata.extend({ file: z.string().min(1).max(4096), programDigest: digest })
export type PythonSource = z.infer<typeof source>
const field = z.strictObject({
  key: z.union([identifier, z.string().regex(/^[0-7]$/)]),
  type: kind,
  value: text,
})
const answer = z
  .strictObject({
    kind: z.enum(['scalar', 'tuple', 'record']),
    fields: z.array(field).min(1).max(8),
  })
  .refine(
    ({ kind, fields }) =>
      new Set(fields.map((f) => f.key)).size === fields.length &&
      fields.every(({ key }, i) =>
        kind === 'scalar'
          ? fields.length === 1 && key === 'value'
          : kind === 'tuple'
            ? key === String(i)
            : identifier.safeParse(key).success,
      ),
  )
export type Answer = z.infer<typeof answer>
const response = z.strictObject({ meta: metadata, answer: answer.nullable() })
const hash = (v: Buffer | string) => createHash('sha256').update(v).digest('hex')
const bridge = hash(worker)
const changed = () => new Error('PYTHON_CHANGED')
const failure = () => new Error('PYTHON_EXECUTION')
const modules = ['stdlib:calendar', 'stdlib:math', 'stdlib:unicodedata', 'stdlib:colorsys']

export const isPythonLibrary = (id: string) => modules.includes(id)

async function read(file: string, max: number) {
  const before = await lstat(file)
  if (!before.isFile() || before.size < 1 || before.size > max || before.mode & 2) throw failure()
  const f = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await f.stat()
    if (
      !info.isFile() ||
      info.ino !== before.ino ||
      info.dev !== before.dev ||
      info.size !== before.size
    )
      throw failure()
    const buf = Buffer.alloc(info.size + 1)
    let pos = 0
    while (pos < buf.length) {
      const { bytesRead } = await f.read(buf, pos, buf.length - pos, pos)
      if (!bytesRead) break
      pos += bytesRead
    }
    if (pos !== info.size || (await f.stat()).ctimeMs !== info.ctimeMs) throw failure()
    return buf.subarray(0, pos)
  } finally {
    await f.close()
  }
}
async function interpreter() {
  if (process.platform !== 'win32')
    for (const path of [
      '/opt/homebrew/bin/python3',
      '/usr/local/bin/python3',
      '/Library/Developer/CommandLineTools/usr/bin/python3',
      '/usr/bin/python3',
    ]) {
      try {
        const executable = await realpath(path)
        if (
          !/^\/(?:usr\/(?:local\/)?bin|(?:usr\/local|opt\/homebrew)\/Cellar\/python@3\.\d+\/[\d._]+\/(?:Frameworks\/Python\.framework\/Versions\/3\.\d+\/)?bin|(?:Library\/Developer\/CommandLineTools\/)?Library\/Frameworks\/Python3?\.framework\/Versions\/3\.\d+\/bin)\/python3(?:\.\d+)?$/.test(
            executable,
          )
        )
          continue
        await access(executable, constants.X_OK)
        return { executable, programDigest: hash(await read(executable, 64 * 1024 * 1024)) }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') break
      }
    }
  throw new Error('PYTHON_UNAVAILABLE')
}
async function snapshot(path: string) {
  if (isPythonLibrary(path)) return { file: path, module: path.slice(7) }
  try {
    if (typeof path !== 'string' || path.startsWith('stdlib:') || extname(path) !== '.py')
      throw failure()
    const file = resolve(path)
    const bytes = await read(file, 65536)
    const code = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    if (code.includes('\0')) throw failure()
    return { file, code, digest: hash(bytes) }
  } catch {
    throw new Error('PYTHON_SOURCE')
  }
}

async function execute(executable: string, request: unknown) {
  const data = JSON.stringify(request)
  if (Buffer.byteLength(data) > 768 * 1024) throw failure()
  const cwd = await mkdtemp(join(await realpath('/tmp'), 'any2mcp-python-'))
  try {
    return await new Promise<unknown>((resolve, reject) => {
      let closed = false
      const child = execFile(
        executable,
        ['-I', '-S', '-B', '-X', 'utf8', '-c', worker],
        {
          cwd,
          shell: false,
          timeout: 4000,
          killSignal: 'SIGKILL',
          encoding: 'buffer',
          maxBuffer: 256 * 1024,
          env: { PATH: '/usr/bin:/bin', HOME: cwd, TMPDIR: cwd, LANG: 'C', LC_ALL: 'C' },
        },
        (err, out, stderr) => {
          if (err || closed || stderr.length) return reject(failure())
          try {
            resolve(JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(out)))
          } catch {
            reject(failure())
          }
        },
      )
      child.stdin?.on('error', () => {
        closed = true
      })
      child.stdin?.end(data, 'utf8')
    })
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

async function run(path: string, call?: { expected: PythonSource; name: string; args: string[] }) {
  const entry = await snapshot(path)
  const binary = await interpreter()
  const { file, ...content } = entry
  if (
    call &&
    (call.expected.programDigest !== binary.programDigest ||
      (entry.digest && entry.digest !== call.expected.sourceDigest))
  )
    throw changed()
  const expected = call && {
    sourceDigest: call.expected.sourceDigest,
    bridgeDigest: call.expected.bridgeDigest,
    version: call.expected.version,
    methods: call.expected.methods,
  }
  const result = await execute(binary.executable, {
    ...content,
    bridge,
    expected,
    name: call?.name,
    args: call?.args,
  }).catch(() => {
    throw failure()
  })
  if (!same(await snapshot(path), entry) || !same(await interpreter(), binary)) throw changed()
  if (result === 'changed') throw changed()
  if (result === 'source') throw new Error('PYTHON_SOURCE')
  const parsed = response.safeParse(result)
  if (!parsed.success) throw failure()
  const { meta, answer } = parsed.data
  if ((expected && !same(meta, expected)) || (entry.digest && entry.digest !== meta.sourceDigest))
    throw changed()
  return { source: { file, programDigest: binary.programDigest, ...meta }, answer }
}

export async function inspectPython(file: string): Promise<PythonSource> {
  return (await run(file)).source
}

export async function callPython(
  raw: PythonSource,
  name: string,
  args: string[],
): Promise<Answer | null> {
  const checked = source.safeParse(raw)
  if (!checked.success) throw changed()
  const expected = checked.data
  const op = expected.methods.find((m) => m.name === name)
  if (!op) throw new Error('PYTHON_CANDIDATE')
  if (!Array.isArray(args) || args.length !== op.parameters.length) return null
  const values = [...args]
  if (op.parameters.some((p, i) => !accepts(p.type, values[i]!) || values[i]!.length > 4096))
    return null
  return (await run(expected.file, { expected, name, args: values })).answer
}
