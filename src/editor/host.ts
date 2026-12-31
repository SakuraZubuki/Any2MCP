import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { mkdtemp, mkdir, writeFile, readFile, realpath, access, rm, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { chainRunner, extension, metadata, runner, settings } from './bridge.js'

function hash(...parts: (Buffer | string)[]) {
  const h = createHash('sha256')
  for (const part of parts) h.update(String(part.length) + ':').update(part)
  return h.digest('hex')
}
export const scriptDigest = (script: string) =>
  hash(JSON.stringify(metadata), JSON.stringify(settings), extension, script)
export const bridgeDigest = scriptDigest(runner)
export const chainBridgeDigest = scriptDigest(chainRunner)

async function regular(path: string, limit: number) {
  const info = await lstat(path)
  if (!info.isFile() || !info.size || info.size > limit) throw new Error('EDITOR_FILE')
  return readFile(path)
}

// Only the standard macOS stable installation is eligible. Ignore PATH and
// inherited VS Code IPC variables so the test runner cannot join another session.
export async function installation() {
  if (process.platform !== 'darwin') throw new Error('EDITOR_UNAVAILABLE')
  const app = '/Applications/Visual Studio Code.app/Contents'
  const resources = join(app, 'Resources/app')
  try {
    const manifest = await regular(join(resources, 'product.json'), 1024 * 1024)
    const pack = await regular(join(resources, 'package.json'), 1024 * 1024)
    const info = await regular(join(app, 'Info.plist'), 1024 * 1024)
    const product = JSON.parse(manifest.toString())
    const version: string = JSON.parse(pack.toString()).version
    if (
      product.darwinBundleIdentifier !== 'com.microsoft.VSCode' ||
      product.applicationName !== 'code' ||
      product.quality !== 'stable' ||
      product.version !== version ||
      !/^\d+\.\d+\.\d+$/.test(version) ||
      !/<key>CFBundleIdentifier<\/key>\s*<string>com\.microsoft\.VSCode<\/string>/.test(
        info.toString(),
      )
    )
      throw new Error()
    const name = info
      .toString()
      .match(/<key>CFBundleExecutable<\/key>\s*<string>(Code|Electron)<\/string>/)?.[1]
    if (!name) throw new Error()
    const binary = join(app, 'MacOS', name)
    if ((await realpath(binary)) !== binary) throw new Error()
    await access(binary, constants.X_OK)
    const executable = await regular(binary, 24 * 1024 * 1024)
    return { binary, version, programDigest: hash(executable, info, manifest, pack) }
  } catch {
    throw new Error('EDITOR_UNAVAILABLE')
  }
}
type Installation = Awaited<ReturnType<typeof installation>>

export function spawnEditor(app: Installation, root: string) {
  const sub = (path: string) => join(root, path)
  const args = [
    '--new-window',
    '--disable-extensions',
    '--disable-updates',
    '--disable-telemetry',
    '--disable-experiments',
    '--skip-welcome',
    '--skip-release-notes',
    '--no-cached-data',
    '--use-inmemory-secretstorage',
    '--sync',
    'off',
    '--user-data-dir=' + sub('data'),
    '--extensions-dir=' + sub('extensions'),
    '--extensionDevelopmentPath=' + sub('lab'),
    '--extensionTestsPath=' + sub('lab/suite.cjs'),
    sub('workspace'),
  ]
  return spawn(app.binary, args, {
    cwd: root,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      HOME: sub('home'),
      CFFIXED_USER_HOME: sub('home'),
      TMPDIR: sub('tmp') + '/',
      PATH: '/usr/bin:/bin',
      LANG: 'en_US.UTF-8',
      SHELL: '/bin/sh',
    },
  })
}
async function launch(app: Installation, root: string) {
  await new Promise<void>((resolve, reject) => {
    const child = spawnEditor(app, root)
    // VS Code helpers may keep inherited pipes open. Wait only for our exact
    // newly spawned process, never locate or signal any other editor process.
    child.stdout.resume()
    child.stderr.resume()
    let timedOut = false
    let force: NodeJS.Timeout | undefined
    const timer = setTimeout(() => {
      timedOut = true
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
      force = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      }, 3000)
    }, 25000)
    child.once('error', () => {
      clearTimeout(timer)
      clearTimeout(force)
      child.stdout.destroy()
      child.stderr.destroy()
      reject(new Error('EDITOR_START'))
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      clearTimeout(force)
      child.stdout.destroy()
      child.stderr.destroy()
      if (timedOut || code !== 0) reject(new Error(timedOut ? 'EDITOR_TIMEOUT' : 'EDITOR_EXIT'))
      else resolve()
    })
  })
}

export async function editorRoot(suite: string) {
  // Short private path avoids IPC socket path length limits in macOS GUI sessions.
  const root = await realpath(await mkdtemp('/tmp/a2e-'))
  try {
    for (const folder of ['data/User', 'extensions', 'lab', 'workspace', 'home', 'tmp'])
      await mkdir(join(root, folder), { recursive: true, mode: 0o700 })
    for (const [name, content] of Object.entries({
      'data/User/settings.json': JSON.stringify(settings),
      'lab/package.json': JSON.stringify(metadata),
      'lab/extension.cjs': extension,
      'lab/suite.cjs': suite,
    }))
      await writeFile(join(root, name), content, { flag: 'wx', mode: 0o600 })
    return root
  } catch (error) {
    await rm(root, { recursive: true, force: true })
    throw error
  }
}

export async function session(
  app: Installation,
  request: unknown,
  chain = false,
): Promise<unknown> {
  const root = await editorRoot(chain ? chainRunner : runner)
  try {
    await writeFile(join(root, 'request.json'), JSON.stringify(request), {
      flag: 'wx',
      mode: 0o600,
    })
    try {
      await launch(app, root)
    } catch (e) {
      if (!(e instanceof Error) || e.message !== 'EDITOR_TIMEOUT') throw e
      const stage = await regular(join(root, 'stage'), 20).catch(() => null)
      const label = stage?.toString() ?? ''
      if (/^(setup|open|show|edit|transform|close)$/.test(label))
        throw new Error('EDITOR_TIMEOUT_' + label.toUpperCase())
      throw e
    }
    const response = await regular(join(root, 'response.json'), 128 * 1024)
    return JSON.parse(response.toString()) as unknown
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
}
