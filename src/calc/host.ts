import { checkedSheet, sheetBatch, type Row as TemplateRow } from '../sheet/grid.js'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { locate, versionPattern, type Installation } from '../office/engine.js'
import {
  checkedRows,
  document,
  exportFilter,
  sandbox,
  sourceFilter,
  targetFilter,
  type Row,
} from './catalog.js'

const execute = promisify(execFile)
const runner = '/usr/bin/sandbox-exec'
async function policyDigest() {
  const info = await lstat(runner)
  if (
    !info.isFile() ||
    info.uid !== 0 ||
    (info.mode & 0o022) !== 0 ||
    info.size > 1024 * 1024 ||
    (await realpath(runner)) !== runner
  )
    throw new Error('CALC_ISOLATION')
  return createHash('sha256')
    .update(await readFile(runner))
    .update(sandbox)
    .digest('hex')
}

async function isolated<T>(run: (dir: string) => Promise<T>) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-calc-'))
  try {
    return await run(await realpath(root))
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 2 })
  }
}
async function invoke(app: Installation, dir: string, args: string[]) {
  // All invocations, including --help and --version, use this child-only policy.
  const { stdout } = await execute(
    runner,
    [
      '-p',
      sandbox,
      app.executable,
      '-env:UserInstallation=' + pathToFileURL(join(dir, 'profile')).href,
      '--headless',
      '--nologo',
      '--norestore',
      '--nodefault',
      ...args,
    ],
    {
      cwd: dir,
      shell: false,
      timeout: 15000,
      killSignal: 'SIGKILL',
      maxBuffer: 128 * 1024,
      encoding: 'utf8',
      env: {
        HOME: dir,
        TMPDIR: dir + '/',
        XDG_CACHE_HOME: join(dir, 'cache'),
        XDG_CONFIG_HOME: join(dir, 'config'),
        XDG_DATA_HOME: join(dir, 'data'),
        PATH: '/usr/bin:/bin',
        LANG: 'en_US.UTF-8',
        LC_ALL: 'en_US.UTF-8',
      },
    },
  )
  return stdout
}

export async function snapshot(checkHelp = false) {
  if (process.platform !== 'darwin') return
  const app = await locate()
  if (!app) return
  if (!app.supports('calc', sourceFilter, targetFilter)) throw new Error('CALC_FILTER')
  const isolationDigest = await policyDigest()
  const version = await isolated(async (dir) => {
    const v = (await invoke(app, dir, ['--version'])).match(/^LibreOffice(?:Dev)?\s+(\S+)\s/)?.[1]
    if (!v || !versionPattern.test(v)) throw new Error('CALC_VERSION')
    if (checkHelp) {
      const help = await invoke(app, dir, ['--help'])
      if (
        !['--headless', '--convert-to', '--outdir', '--infilter'].every((flag) =>
          help.includes(flag),
        )
      )
        throw new Error('CALC_INTERFACE')
    }
    return v
  })
  const run = (template: string, max: number) =>
    isolated(async (dir) => {
      const file = join(dir, 'numbers.fods')
      await writeFile(file, template, { flag: 'wx', mode: 0o600 })
      await invoke(app, dir, [
        '--infilter=' + sourceFilter,
        '--convert-to',
        exportFilter,
        '--outdir',
        dir,
        file,
      ])
      const out = join(dir, 'numbers.csv')
      const info = await lstat(out)
      if (!info.isFile() || !info.size || info.size > max) throw new Error('CALC_OUTPUT')
      const text = await readFile(out, 'utf8')
      return text.replace(/\r\n/g, '\n')
    })
  return {
    version,
    programDigest: app.programDigest,
    registryDigest: app.registryDigest,
    isolationDigest,
    async calculate(rows: readonly Row[]) {
      const template = document(rows)
      return checkedRows(rows, await run(template, 8192))
    },
    async calculateSheet(rows: readonly TemplateRow[]) {
      return checkedSheet(rows, await run(sheetBatch(rows), 16384))
    },
  }
}
export type Snapshot = NonNullable<Awaited<ReturnType<typeof snapshot>>>
type Identity = Omit<Snapshot, 'calculate' | 'calculateSheet'>
export const matches = (current: Identity, expected: Identity) =>
  current.version === expected.version &&
  current.programDigest === expected.programDigest &&
  current.registryDigest === expected.registryDigest &&
  current.isolationDigest === expected.isolationDigest
