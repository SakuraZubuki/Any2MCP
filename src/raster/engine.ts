import { execFile } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { digest, validatePNG } from './collection.js'
import { installation, type Installation, type Reader, readers } from './engine-install.js'
import { ocrLine } from './engine-output.js'
import { probePng } from './engine-probe.js'

export { readers, type Reader }
export type Engine = {
  reader: Reader
  version: string
  programDigest: string
  witnessDigest: string
}

const changed = () => new Error('RASTER_READER_CHANGED')
const failed = () => new Error('RASTER_READER_FAILED')
const probe = probePng()

type Session = { program: Installation; cwd: string; deadline: number }
function run({ program, cwd, deadline }: Session, args: string[], input?: Buffer) {
  const timeout = Math.min(4000, Math.floor(deadline - performance.now()))
  if (timeout < 1) throw failed()
  return new Promise<string>((resolve, reject) => {
    let closed = false
    const child = execFile(
      program.executable,
      args,
      {
        cwd,
        shell: false,
        encoding: 'buffer',
        timeout,
        killSignal: 'SIGKILL',
        maxBuffer: 16 * 1024,
        env: {
          PATH: '/usr/bin:/bin',
          LANG: 'C',
          LC_ALL: 'C',
          OMP_THREAD_LIMIT: '1',
          HOME: cwd,
          XDG_CONFIG_HOME: cwd,
          TMPDIR: cwd,
        },
      },
      (error, out, err) => {
        if (error || err.length || closed) return reject(failed())
        try {
          resolve(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(out))
        } catch {
          reject(failed())
        }
      },
    )
    child.stdin?.on('error', () => {
      closed = true
    })
    child.stdin?.end(input)
  })
}

const versions: Record<Reader, [string[], RegExp]> = {
  magick: [['-version'], /^Version: ImageMagick (7\.\d+\.\d+(?:-\d+)?) /],
  exiftool: [['-config', '', '-ver'], /^(\d+\.\d+)\n$/],
  sips: [['--version'], /^sips-(\d+(?:\.\d+)*)\n$/],
  tesseract: [['--version'], /^tesseract (\d+\.\d+\.\d+)(?:\n|$)/],
}
async function version(session: Session) {
  const [args, pattern] = versions[session.program.reader]
  const value = pattern.exec(await run(session, args))?.[1]
  if (!value || value.length > 48) throw failed()
  return value
}

async function extract(s: Session, png: Buffer, witness = false): Promise<Record<string, string>> {
  let line: string
  switch (s.program.reader) {
    case 'magick':
      line = await run(
        s,
        [
          'identify',
          '-limit',
          'thread',
          '1',
          '-limit',
          'time',
          '4',
          '-limit',
          'memory',
          '64MiB',
          '-limit',
          'map',
          '0',
          '-limit',
          'disk',
          '0',
          '-ping',
          '-format',
          '%w\t%h\n',
          'png:-',
        ],
        png,
      )
      break
    case 'exiftool':
      line = await run(
        s,
        ['-config', '', '-n', '-T', '-PNG:ImageWidth', '-PNG:ImageHeight', '-'],
        png,
      )
      break
    case 'sips': {
      const file = witness ? 'probe.png' : 'source.png'
      await writeFile(join(s.cwd, file), png, { flag: 'wx', mode: 0o600 })
      const raw = await run(s, ['-g', 'pixelWidth', '-g', 'pixelHeight', file])
      const prefix = join(s.cwd, file) + '\n'
      if (!raw.startsWith(prefix)) throw failed()
      const match = /^  pixelWidth: (\d+)\n  pixelHeight: (\d+)\n$/.exec(raw.slice(prefix.length))
      if (!match) throw failed()
      line = match[1] + '\t' + match[2] + '\n'
      break
    }
    case 'tesseract': {
      if (!s.program.model) throw failed()
      const raw = await run(
        s,
        ['stdin', 'stdout', '-l', 'eng', '--psm', '7', '--tessdata-dir', s.program.model],
        png,
      )
      return { text: ocrLine(raw) }
    }
  }
  const [, width, height] = /^([1-9][0-9]{0,3})\t([1-9][0-9]{0,3})\n$/.exec(line) ?? []
  if (
    !width ||
    !height ||
    png.readUInt32BE(16) !== Number(width) ||
    png.readUInt32BE(20) !== Number(height)
  )
    throw failed()
  return { width, height }
}

async function recheck({ program }: Session) {
  if (!same(program, await installation(program.reader))) throw changed()
}

async function withReader<T>(
  reader: Reader,
  expected: Engine | undefined,
  use: (s: Session, engine: Engine) => Promise<T>,
) {
  try {
    const deadline = performance.now() + 12000
    const program = await installation(reader)
    if (expected && expected.programDigest !== program.programDigest) throw changed()
    const cwd = await mkdtemp(join(await realpath('/tmp'), 'any2mcp-raster-'))
    try {
      const session = { program, cwd, deadline }
      const current = await version(session)
      if (expected && current !== expected.version) throw changed()
      const observed = await extract(session, probe, true)
      if (reader === 'tesseract' && observed.text !== 'TEST') throw changed()
      const engine = {
        reader,
        version: current,
        programDigest: program.programDigest,
        witnessDigest: digest(
          JSON.stringify(['png-v1', reader, current, observed, program.modelDigest]),
        ),
      }
      if (expected && !same(engine, expected)) throw changed()
      await recheck(session)
      return await use(session, engine)
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  } catch (e) {
    if (
      e instanceof Error &&
      /^RASTER_(?:READER_(?:UNAVAILABLE|FAILED|CHANGED)|OCR_OUTPUT)$/.test(e.message)
    )
      throw e
    throw failed()
  }
}

export async function inspectReader(reader: Reader): Promise<Engine> {
  return withReader(reader, undefined, async (_, engine) => engine)
}

// Internal boundary: callers pass fully validated PNG snapshots only.
// Copy immediately so the original buffer cannot change while we probe.
export async function readImage(engine: Engine, bytes: Buffer): Promise<Record<string, string>> {
  if (!engine || !readers.includes(engine.reader)) throw changed()
  const { reader, version: current, programDigest, witnessDigest } = engine
  if (!Buffer.isBuffer(bytes) || bytes.length < 45 || bytes.length > 4 * 1024 * 1024)
    throw new Error('RASTER_IMAGE')
  const png = Buffer.from(bytes)
  validatePNG(png)
  return withReader(
    reader,
    { reader, version: current, programDigest, witnessDigest },
    async (session) => {
      const result = await extract(session, png)
      await recheck(session)
      if ((await version(session)) !== current) throw changed()
      return result
    },
  )
}
