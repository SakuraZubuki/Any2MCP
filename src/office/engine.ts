import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, delimiter } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import type { Plan } from './formats.js'

const execute = promisify(execFile)
const digest = (...parts: Buffer[]) => {
  const hash = createHash('sha256')
  for (const data of parts) hash.update(String(data.length) + ':').update(data)
  return hash.digest('hex')
}

function candidates() {
  const explicit = process.env.ANY2MCP_SOFFICE
  if (explicit !== undefined) {
    if (!isAbsolute(explicit)) throw new Error('OFFICE_INSTALLATION')
    return [explicit]
  }
  if (process.platform === 'darwin') {
    const bundle = 'LibreOfficeDev.app/Contents/MacOS/soffice'
    const defaults = [
      '/Applications/LibreOffice.app/Contents/MacOS/soffice',
      '/Applications/' + bundle,
      '/opt/homebrew/bin/soffice',
      '/usr/local/bin/soffice',
    ]
    // Recognize the managed headless package layout. Never execute a PATH wrapper.
    for (const dir of (process.env.PATH ?? '').split(delimiter)) {
      if (isAbsolute(dir) && dir.endsWith('/dependencies/bin/override'))
        defaults.push(resolve(dir, '../../native/libreoffice-headless/libreoffice', bundle))
    }
    return defaults
  }
  if (process.platform === 'linux')
    return [
      '/usr/bin/soffice',
      '/usr/lib/libreoffice/program/soffice',
      '/opt/libreoffice/program/soffice',
    ]
  return []
}

async function regular(path: string, max = 4 * 1024 * 1024) {
  const info = await lstat(path)
  if (!info.isFile() || !info.size || info.size > max) throw new Error('OFFICE_FILE')
  return readFile(path)
}

function filters(xml: string, service: string) {
  const permissions = new Map<string, string[]>()
  for (const [, meta, group] of xml.matchAll(
    /<oor:component-data\s+([^>]+)>([\s\S]*?)<\/oor:component-data>/g,
  )) {
    if (
      !meta?.includes('oor:package="org.openoffice.TypeDetection"') ||
      !meta.includes('oor:name="Filter"') ||
      !group
    )
      continue
    for (const [, name, node] of group.matchAll(
      /<node oor:name="([^"]+)" oor:op="replace">([\s\S]*?)<\/node>/g,
    )) {
      if (!node || !name) continue
      const value = (key: string) =>
        node.split('<prop oor:name="' + key + '"><value>')[1]?.split('</value>')[0]
      if (value('DocumentService') === service)
        permissions.set(name, (value('Flags') ?? '').split(/\s+/))
    }
  }
  return permissions
}

async function inspect(executable: string) {
  const root = dirname(dirname(executable))
  const mac = process.platform === 'darwin'
  if (
    basename(executable) !== 'soffice' ||
    basename(dirname(executable)) !== (mac ? 'MacOS' : 'program') ||
    (!mac && process.platform !== 'linux')
  )
    throw new Error('OFFICE_INSTALLATION')
  await access(executable, constants.X_OK)
  const launcher = await regular(executable, 48 * 1024 * 1024)
  const companion = mac
    ? await regular(join(root, 'Info.plist'))
    : await regular(join(root, 'program/soffice.bin'), 64 * 1024 * 1024)
  if (
    mac &&
    (!root.endsWith('.app/Contents') ||
      !/<key>CFBundleIdentifier<\/key>\s*<string>org\.libreoffice\.[\w.]+<\/string>/.test(
        companion.toString(),
      ) ||
      !/<key>CFBundleExecutable<\/key>\s*<string>soffice<\/string>/.test(companion.toString()))
  )
    throw new Error('OFFICE_INSTALLATION')
  const registry = join(root, mac ? 'Resources' : 'share', 'registry')
  if ((await realpath(registry)) !== registry) throw new Error('OFFICE_REGISTRY')
  const writer = await regular(join(registry, 'writer.xcd'))
  const calc = await regular(join(registry, 'calc.xcd'))
  const modules = {
    writer: filters(writer.toString(), 'com.sun.star.text.TextDocument'),
    calc: filters(calc.toString(), 'com.sun.star.sheet.SpreadsheetDocument'),
  }
  if (!modules.writer.size || !modules.calc.size) throw new Error('OFFICE_REGISTRY')
  return {
    executable,
    programDigest: digest(launcher, companion),
    registryDigest: digest(writer, calc),
    supports(module: keyof typeof modules, source: string, target: string) {
      return (
        !!modules[module].get(source)?.includes('IMPORT') &&
        !!modules[module].get(target)?.includes('EXPORT')
      )
    },
  }
}
export type Installation = Awaited<ReturnType<typeof inspect>>
export async function locate() {
  for (const candidate of candidates()) {
    let path: string
    try {
      path = await realpath(candidate)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw new Error('OFFICE_INSTALLATION')
    }
    return inspect(path)
  }
}

async function isolated<T>(work: (dir: string) => Promise<T>) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-office-'))
  try {
    return await work(await realpath(root))
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 2 })
  }
}
async function invoke(app: Installation, dir: string, args: string[]) {
  const locale = process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8'
  const { stdout } = await execute(
    app.executable,
    [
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
      encoding: 'utf8',
      timeout: 15000,
      killSignal: 'SIGKILL',
      maxBuffer: 128 * 1024,
      env: {
        HOME: dir,
        TMPDIR: dir + '/',
        XDG_CACHE_HOME: join(dir, 'cache'),
        XDG_CONFIG_HOME: join(dir, 'config'),
        XDG_DATA_HOME: join(dir, 'data'),
        PATH: '/usr/bin:/bin',
        LANG: locale,
        LC_ALL: locale,
      },
    },
  )
  return stdout
}
export const versionPattern = /^\d+(?:\.\d+){1,5}(?:\.(?:alpha|beta|rc)\d+)?$/
export async function identify(app: Installation, checkHelp = false) {
  return isolated(async (dir) => {
    const version = (await invoke(app, dir, ['--version'])).match(
      /^LibreOffice(?:Dev)?\s+(\S+)\s/,
    )?.[1]
    if (!version || !versionPattern.test(version)) throw new Error('OFFICE_VERSION')
    if (checkHelp) {
      const help = await invoke(app, dir, ['--help'])
      if (
        !['--headless', '--convert-to', '--outdir', '--infilter'].every((option) =>
          help.includes(option),
        )
      )
        throw new Error('OFFICE_HELP')
    }
    return version
  })
}

export async function convert(app: Installation, plan: Plan) {
  return isolated(async (dir) => {
    const source = join(dir, 'input.' + plan.extension)
    await writeFile(source, plan.content, { flag: 'wx', mode: 0o600 })
    await invoke(app, dir, [
      '--infilter=' + plan.inputFilter,
      '--convert-to',
      plan.exportFilter,
      '--outdir',
      dir,
      source,
    ])
    const raw = await regular(join(dir, 'input.' + plan.exportFilter.split(':')[0]), 1024 * 1024)
    return new TextDecoder('utf8', { fatal: true }).decode(raw).replace(/\r\n/g, '\n')
  })
}
