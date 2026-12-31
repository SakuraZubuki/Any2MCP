import { execFile } from 'node:child_process'
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { z } from 'zod'
import { sandbox as offline } from '../calc/catalog.js'
import { prepare, verify } from '../office/formats.js'
import { hash, regular } from './local.js'
import {
  families,
  officeFormats,
  sheetRecipe,
  textFilter,
  type Family,
  type OfficeFormat,
} from './native-office-registry.js'

const execute = promisify(execFile)
const runner = '/usr/bin/sandbox-exec'
// Pass paths as policy parameters. A reviewed bundle may itself be located
// inside the home directory, but its siblings must not be used as inputs.
const sandbox =
  offline +
  `
(deny file-read-data (subpath "/Users") (subpath (param "ACCOUNT")))
(allow file-read-data (subpath (param "APP")) (subpath (param "PRIVATE")))
(deny file-write*)
(allow file-write* (subpath (param "PRIVATE")) (literal "/dev/null"))`
const encoded = textFilter + ':UTF8,LF,,,'
const sample = 'Studio report 42\n春季复盘  23\n\nInk & paper'
const sheetSample = [
  ['Code', 'Area', 'Item'],
  ['0042', '北区', 'Ink, blue'],
  ['0031', '', 'Paper "A4"'],
]
const utf8 = new TextDecoder('utf-8', { fatal: true })
const normalize = (text: string) => text.replaceAll('\r\n', '\n')

// Writer is forced to import the generated file as UTF-8 plain text. Never
// let text select a path, a command-line option, markup or an external URL.
export const nativeOfficeText = z
  .string()
  .min(1)
  .max(4096)
  .refine((text) => {
    const value = normalize(text)
    return (
      !!value.trim() &&
      value.split('\n').length <= 128 &&
      Buffer.from(value).toString() === value &&
      !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value.replace(/[\n\t]/g, '')) &&
      !/(?:[a-z][a-z0-9+.-]*:\/\/|\b(?:file|mailto|macro|javascript|data):\S|\bwww\.)/iu.test(
        value.normalize('NFKC'),
      )
    )
  })

// The TSV encoder from the existing Calc provider quotes all cells, sets
// every column to type 2 (text) and disables formula evaluation on import.
function sheetPlan(rows: string[][]) {
  return prepare(sheetRecipe, rows.map((row) => row.join('\t')).join('\n'))
}

const cell = z
  .string()
  .max(512)
  .refine(
    (value) =>
      !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) &&
      !/[\[\]$!#|]|^−/u.test(value.normalize('NFKC').trim()),
  )
export const nativeOfficeRows = z
  .array(z.array(cell).min(2).max(16))
  .min(1)
  .max(128)
  .refine((rows) => {
    // Calc removes entirely empty trailing columns. Reject those shapes before
    // starting the converter. The shared plan checks the rectangle, cell
    // prefixes, external references and Unicode validity before encoding.
    if (!rows.some((row) => row.at(-1)) || rows.length > 128) return false
    try {
      return sheetPlan(rows).content.length <= 4096
    } catch {
      return false
    }
  })

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error('LIVE_OFFICE_' + reason)
}

// Inspection never invokes the supplied application. Pin the launcher,
// installed registries, startup configuration, key native modules and isolation
// policy. This still requires a trusted installation, not just a bundle ID.
async function inspectBundle(file: string) {
  if (process.platform !== 'darwin' || !isAbsolute(file) || !file.endsWith('.app')) return
  if (!(await lstat(file).catch(() => undefined))?.isDirectory()) return
  const bundle = await realpath(file)
  const root = join(bundle, 'Contents')
  const parts: [string, string][] = []
  async function component(name: string, limit = 1024 * 1024) {
    const path = join(root, name)
    check((await realpath(path)) === path, 'INSTALLATION')
    const bytes = await regular(path, limit)
    parts.push([name, hash(bytes)])
    return bytes
  }
  const plist = (await component('Info.plist').catch(() => undefined))?.toString()
  if (
    !plist ||
    !/<key>CFBundleIdentifier<\/key>\s*<string>org\.libreoffice\.script<\/string>/.test(plist) ||
    !/<key>CFBundleExecutable<\/key>\s*<string>soffice<\/string>/.test(plist)
  )
    return
  const executable = join(root, 'MacOS/soffice')
  const launcher = await component('MacOS/soffice', 48 * 1024 * 1024)
  check(
    ['cffaedfe', 'cafebabe', 'cafebabf'].includes(launcher.subarray(0, 4).toString('hex')) &&
      (await lstat(executable)).mode & 0o111,
    'INSTALLATION',
  )
  const registries = new Map<Family, Buffer>()
  for (const family of families) {
    const name = 'Resources/registry/' + family + '.xcd'
    if (
      await lstat(join(root, name)).catch((err) => {
        if (err.code !== 'ENOENT') throw err
      })
    )
      registries.set(family, await component(name, 4 * 1024 * 1024))
  }
  for (const name of [
    'bootstraprc',
    'fundamentalrc',
    'sofficerc',
    'versionrc',
    'services/services.rdb',
  ])
    await component('Resources/' + name, 4 * 1024 * 1024)
  for (const name of [
    'libsofficeapp',
    'libswlo',
    'libsw_writerfilterlo',
    'libpdffilterlo',
    'libsclo',
    'libscfiltlo',
    'libooxlo',
  ]) {
    const module = 'Frameworks/' + name + '.dylib'
    // Some releases merge modules into a single library.
    if (await lstat(join(root, module)).catch(() => undefined))
      await component(module, 96 * 1024 * 1024)
  }
  const info = await lstat(runner)
  check(info.uid === 0 && !(info.mode & 0o022) && (await realpath(runner)) === runner, 'ISOLATION')
  const runnerDigest = hash(await regular(runner, 1024 * 1024))
  const fingerprint = (inputs: [string, string][]) =>
    hash(JSON.stringify([inputs, sandbox, runnerDigest]))
  const digest = fingerprint(parts)
  // Pin every registry for the installation, but keep independent trial
  // identities when a different document family's declaration changes.
  const familyDigest = (family: Family) =>
    fingerprint(
      parts.filter(
        ([name]) =>
          !name.startsWith('Resources/registry/') ||
          name === 'Resources/registry/' + family + '.xcd',
      ),
    )
  return { executable, registries, digest, familyDigest, bundle }
}

async function isolated<T>(work: (dir: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-native-office-'))
  try {
    return await work(await realpath(dir))
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 2 })
  }
}

type Invoke = (dir: string, ...args: string[]) => Promise<string>
function launch(executable: string, bundle: string): Invoke {
  return async (dir, ...args) => {
    const { stdout } = await execute(
      runner,
      [
        '-D',
        'ACCOUNT=' + homedir(),
        '-D',
        'APP=' + bundle,
        '-D',
        'PRIVATE=' + dir,
        '-p',
        sandbox,
        executable,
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
          PATH: '/usr/bin:/bin',
          LANG: 'en_US.UTF-8',
          LC_ALL: 'en_US.UTF-8',
          XDG_CONFIG_HOME: join(dir, 'config'),
          XDG_CACHE_HOME: join(dir, 'cache'),
          XDG_DATA_HOME: join(dir, 'data'),
        },
      },
    )
    return stdout
  }
}

// This is a structure check on a document we just generated. It does not
// claim the rendered text or layout was independently verified.
function verifyPDF(bytes: Buffer) {
  const pdf = bytes.toString('latin1')
  const offset = pdf.match(/startxref\s+(\d{1,8})\s+%%EOF\s*$/)?.[1]
  check(
    /^%PDF-(?:1\.[4-7]|2\.0)\s/.test(pdf) &&
      offset &&
      pdf.startsWith('xref', Number(offset)) &&
      /\/Type\s*\/Catalog\b/.test(pdf) &&
      /\/Type\s*\/Page\b/.test(pdf) &&
      /\/Type\s*\/Pages\b/.test(pdf) &&
      /\/Contents\s+\d+\s+0\s+R/.test(pdf) &&
      !/\/(?:JavaScript|Launch|EmbeddedFile|URI)\b/.test(pdf),
    'OUTPUT',
  )
}

function planFor(format: OfficeFormat, input: string | string[][]) {
  if (format.family === 'calc') {
    const result = nativeOfficeRows.safeParse(input)
    check(result.success, 'ROWS')
    const plan = sheetPlan(result.data)
    return {
      extension: plan.extension,
      content: plan.content,
      inputFilter: plan.inputFilter,
      readExtension: 'csv',
      readFilter: plan.exportFilter,
      validate: (read: string) => verify(sheetRecipe, plan, read),
    }
  }
  const result = nativeOfficeText.safeParse(input)
  check(result.success, 'TEXT')
  const content = normalize(result.data) + '\n'
  return {
    extension: 'txt',
    content,
    inputFilter: encoded,
    readExtension: 'txt',
    readFilter: 'txt:' + encoded,
    validate: (read: string) => check(read === content, 'READBACK'),
  }
}

async function render(run: Invoke, format: OfficeFormat, plan: ReturnType<typeof planFor>) {
  const { extension, filter, mediaType, verified } = format
  return isolated(async (dir) => {
    const source = join(dir, 'page.' + plan.extension)
    const target = join(dir, 'page.' + extension)
    await writeFile(source, plan.content, { flag: 'wx', mode: 0o600 })
    await run(
      dir,
      '--infilter=' + plan.inputFilter,
      '--convert-to',
      extension + ':' + filter,
      '--outdir',
      dir,
      source,
    )
    const bytes = await regular(target, 4 * 1024 * 1024)
    if (extension === 'pdf') verifyPDF(bytes)
    else {
      check(
        bytes.readUInt32LE(0) === 0x04034b50 &&
          (extension === 'odt' || extension === 'ods'
            ? bytes.includes('mimetype' + mediaType) && bytes.includes('content.xml')
            : bytes.includes('[Content_Types].xml') &&
              bytes.includes(
                extension === 'xlsx' ? 'xl/worksheets/sheet1.xml' : 'word/document.xml',
              )),
        'OUTPUT',
      )
      // A separate output directory prevents checking the original input
      // when the application exits without actually exporting a file.
      const back = join(dir, 'readback')
      await mkdir(back, { mode: 0o700 })
      await run(
        dir,
        '--infilter=' + filter,
        '--convert-to',
        plan.readFilter,
        '--outdir',
        back,
        target,
      )
      const read = utf8.decode(await regular(join(back, 'page.' + plan.readExtension), 32768))
      plan.validate(normalize(read))
      check(bytes.equals(await regular(target, 4 * 1024 * 1024)), 'READBACK')
    }
    return { extension, bytes, mediaType, verified }
  })
}

export async function discoverOffice(
  file: string,
  mode: 'inspect' | 'trial' | 'serve',
  approved?: string[],
) {
  const app = await inspectBundle(file).catch(() => {
    throw new Error('LIVE_OFFICE_INSTALLATION')
  })
  if (!app) return
  check(approved === undefined || Array.isArray(approved), 'ACTION')
  const formats = [...app.registries].flatMap(([family, bytes]) => officeFormats(bytes, family))
  const candidates = formats.map((f) => f.action)
  const run = launch(app.executable, app.bundle)
  const permitted = new Map<string, OfficeFormat>()
  const recheck = async () => {
    const current = await inspectBundle(file).catch(() => undefined)
    check(
      current && current.digest === app.digest && current.executable === app.executable,
      'CHANGED',
    )
  }
  const probe = (f: OfficeFormat) => planFor(f, f.family === 'calc' ? sheetSample : sample)
  const selected = formats.filter((f) => approved?.includes(f.action) ?? mode === 'trial')
  if (mode === 'trial' && selected.length) {
    await recheck()
    await isolated(async (dir) => {
      const help = await run(dir, '--help')
      check(
        ['--headless', '--infilter', '--convert-to', '--outdir'].every((flag) =>
          help.includes(flag),
        ),
        'INTERFACE',
      )
    }).catch(() => {
      throw new Error('LIVE_OFFICE_INTERFACE')
    })
    for (const format of selected) {
      await recheck()
      const plan = probe(format)
      const passed = await render(run, format, plan).then(
        () => true,
        () => false,
      )
      if (passed) permitted.set(format.action, format)
    }
    await recheck()
  }
  if (mode === 'serve') for (const format of selected) permitted.set(format.action, format)
  return {
    digest: app.digest,
    candidates,
    formats: formats.map((f) => ({ ...f })),
    actions: [...permitted.keys()],
    witness(action: string) {
      const format = permitted.get(action)
      check(format, 'ACTION')
      const { content, inputFilter, readFilter } = probe(format)
      return {
        ...format,
        installation: app.familyDigest(format.family),
        probeDigest: hash(JSON.stringify([content, inputFilter, readFilter, format])),
        probes: 1,
      }
    },
    async convert(action: string, input: string | string[][]) {
      const format = permitted.get(action)
      check(format, 'ACTION')
      const plan = planFor(format, input)
      await recheck()
      const result = await render(run, format, plan).catch(() => {
        throw new Error('LIVE_OFFICE_EXPORT')
      })
      await recheck()
      return result
    },
  }
}
