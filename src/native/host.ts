import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, mkdtemp, access, writeFile, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { extname, isAbsolute, join, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { bridge } from './bridge.js'

export const hash = (text: string) => createHash('sha256').update(text).digest('hex')
export const bridgeDigest = hash(bridge)
export type NativeSource = Readonly<{ file: string; sourceDigest: string }>

export async function snapshot(file: string) {
  try {
    if (extname(file) !== '.swift') throw new Error()
    const handle = await open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    try {
      const info = await handle.stat()
      if (!info.isFile() || !info.size || info.size > 128 * 1024) throw new Error()
      const bytes = await handle.readFile()
      if (bytes.length !== info.size) throw new Error()
      const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      if (source.includes('\0')) throw new Error()
      return { source, sourceDigest: hash(source) }
    } finally {
      await handle.close()
    }
  } catch {
    throw new Error('NATIVE_SOURCE')
  }
}

export async function loadNativeSources(paths: string[]) {
  const grants = new Map<string, NativeSource>()
  for (const value of paths) {
    const file = resolve(value)
    const { sourceDigest } = await snapshot(file)
    if (grants.has(sourceDigest)) throw new Error('DUPLICATE_NATIVE_SOURCE')
    grants.set(sourceDigest, Object.freeze({ file, sourceDigest }))
  }
  return grants
}

function launch(executable: string, args: string[], cwd: string, input: string, compile = false) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      executable,
      args,
      {
        cwd,
        shell: false,
        encoding: 'utf8',
        killSignal: 'SIGKILL',
        timeout: compile ? 45000 : 6000,
        maxBuffer: 2 * 1024 * 1024,
        env: {
          PATH: '/usr/bin:/bin',
          LANG: 'en_US.UTF-8',
          TMPDIR: cwd + '/',
          ...(compile ? { HOME: homedir() } : { HOME: cwd, CFFIXED_USER_HOME: cwd }),
        },
      },
      (error, out) => {
        if (error)
          return reject(
            new Error(
              compile
                ? 'NATIVE_COMPILE'
                : error.code === 21
                  ? 'NATIVE_LAYOUT_CHANGED'
                  : 'NATIVE_EXECUTION',
            ),
          )
        resolve(out)
      },
    )
    child.stdin?.on('error', () => reject(new Error('NATIVE_EXECUTION')))
    child.stdin?.end(input)
  })
}

async function compiler(dir: string) {
  if (process.platform !== 'darwin') throw new Error('NATIVE_UNAVAILABLE')
  try {
    // Check the selected SDK and actual binary. Calling the shim directly can prompt installation.
    const root = (await launch('/usr/bin/xcode-select', ['-p'], dir, '', true)).trim()
    if (!isAbsolute(root)) throw new Error()
    const xcode = root.endsWith('/Contents/Developer')
    const path = join(root, xcode ? 'Toolchains/XcodeDefault.xctoolchain' : '', 'usr/bin/swiftc')
    const sdk = join(root, xcode ? 'Platforms/MacOSX.platform/Developer' : '', 'SDKs/MacOSX.sdk')
    await access(path, constants.X_OK)
    await access(sdk, constants.R_OK)
    return { path, sdk }
  } catch {
    throw new Error('NATIVE_UNAVAILABLE')
  }
}

export type Call = (request: unknown) => Promise<unknown>
export async function withPanel<T>(source: string, work: (call: Call) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-native-'))
  try {
    const swift = await compiler(dir)
    // The compiler gets only the fixed bridge and the exact in-memory source snapshot.
    await writeFile(join(dir, 'main.swift'), bridge, { flag: 'wx', mode: 0o600 })
    await writeFile(join(dir, 'Panel.swift'), source, { flag: 'wx', mode: 0o600 })
    await launch(
      swift.path,
      [
        '-sdk',
        swift.sdk,
        '-swift-version',
        '5',
        '-parse-as-library',
        '-module-name',
        'ReviewedPanel',
        'main.swift',
        'Panel.swift',
        '-o',
        'panel',
      ],
      dir,
      '',
      true,
    )
    return await work(async (request) => {
      const out = await launch(join(dir, 'panel'), [], dir, JSON.stringify(request))
      try {
        return JSON.parse(out) as unknown
      } catch {
        throw new Error('NATIVE_RESPONSE')
      }
    })
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 2 })
  }
}
