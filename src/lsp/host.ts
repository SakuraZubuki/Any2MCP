import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { mkdtemp, mkdir, open, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  hash,
  languages,
  profiles,
  typescript,
  version,
  methods,
  uri,
  type Language,
} from './model.js'
import { checkText } from './text.js'
import { Frames, capabilities, protocol, receive, type Pending, type Session } from './transport.js'
export type { Session } from './transport.js'

const app = '/Applications/Visual Studio Code.app/Contents/Resources/app'
export async function regular(path: string, limit: number) {
  if ((await realpath(path)) !== path) throw new Error('LSP_CHANGED')
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile() || !info.size || info.size > limit) throw new Error('LSP_CHANGED')
    const bytes = Buffer.alloc(info.size + 1)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    const after = await handle.stat()
    if (
      bytesRead !== info.size ||
      after.ctimeMs !== info.ctimeMs ||
      after.size !== info.size ||
      (await realpath(path)) !== path
    )
      throw new Error('LSP_CHANGED')
    return bytes.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}
async function manifest(path: string) {
  return JSON.parse((await regular(join(path, 'package.json'), 1024 * 1024)).toString('utf8'))
}
async function verified(path: string, limit: number, digest: string) {
  const data = await regular(path, limit)
  if (hash(data) !== digest) throw new Error('LSP_CHANGED')
  return data
}

async function stage(root: string, language: Language) {
  const profile = profiles[language]
  const extension = join(app, 'extensions', language + '-language-features')
  const server = join(extension, 'server')
  const product = JSON.parse(
    (await regular(join(app, 'product.json'), 1024 * 1024)).toString('utf8'),
  )
  const srv = await manifest(server)
  if (
    product.darwinBundleIdentifier !== 'com.microsoft.VSCode' ||
    product.quality !== 'stable' ||
    product.version !== version ||
    (await manifest(app)).version !== version ||
    (await manifest(extension)).name !== language + '-language-features' ||
    srv.name !== 'vscode-' + language + '-languageserver' ||
    srv.type !== 'module' ||
    srv.version !== profile.serverVersion
  )
    throw new Error('LSP_CHANGED')
  const source = await verified(
    join(server, 'dist/node', language + 'ServerMain.js'),
    2 * 1024 * 1024,
    profile.programDigest,
  )
  await writeFile(join(root, 'server.mjs'), source, exclusive)
  if (language === 'html') {
    const pkg = 'node_modules/typescript'
    const dep = join(app, 'extensions', pkg)
    const metadata = await verified(join(dep, 'package.json'), 8192, typescript.manifest)
    if (JSON.parse(metadata.toString()).version !== typescript.version)
      throw new Error('LSP_CHANGED')
    const module = await verified(
      join(dep, 'lib/typescript.js'),
      12 * 1024 * 1024,
      typescript.module,
    )
    await stageTypescript(root, metadata, module)
  }
  return 'server.mjs' as const
}

export const exclusive = { flag: 'wx', mode: 0o400 }
export async function stageTypescript(root: string, metadata: Buffer, module: Buffer) {
  const pkg = 'node_modules/typescript'
  await mkdir(join(root, pkg, 'lib'), { recursive: true, mode: 0o700 })
  await writeFile(join(root, pkg, 'package.json'), metadata, exclusive)
  await writeFile(join(root, pkg, 'lib/typescript.js'), module, exclusive)
}
type Entry = 'server.mjs' | 'server.cjs'
export const offline = '(version 1)(allow default)(deny network*)(deny file-write*)'

let active = 0
export async function withServer<T>(language: Language, run: (session: Session) => Promise<T>) {
  return withStagedServer(language, stage, run)
}

export async function withStagedServer<T>(
  language: Language,
  prepare: (root: string, language: Language) => Promise<Entry>,
  run: (session: Session) => Promise<T>,
) {
  if (process.platform !== 'darwin' || !languages.includes(language))
    throw new Error('LSP_UNAVAILABLE')
  if (active >= 3) throw new Error('LSP_BUSY')
  active++
  try {
    const root = await mkdtemp(join(await realpath(tmpdir()), 'any2mcp-lsp-'))
    try {
      if (/[*\r\n,]/.test(root)) throw new Error('LSP_UNAVAILABLE')
      let entry: Entry
      try {
        entry = await prepare(root, language)
      } catch (e) {
        if (e instanceof Error && e.message === 'LSP_CHANGED') throw e
        throw new Error('LSP_UNAVAILABLE')
      }
      return await communicate(root, entry, language, run)
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  } finally {
    active--
  }
}

async function communicate<T>(
  root: string,
  entry: Entry,
  language: Language,
  run: (session: Session) => Promise<T>,
) {
  const document = { uri: uri(language) }
  const permission = process.allowedNodeEnvironmentFlags.has('--permission')
    ? '--permission'
    : '--experimental-permission'
  const child = spawn(
    '/usr/bin/sandbox-exec',
    [
      '-p',
      offline,
      process.execPath,
      permission,
      '--allow-fs-read=' + root,
      '--no-global-search-paths',
      '--no-addons',
      '--max-old-space-size=80',
      join(root, entry),
      '--stdio',
    ],
    {
      cwd: root,
      env: { HOME: root, TMPDIR: root },
      shell: false,
      stdio: ['pipe', 'pipe', 'ignore'],
    },
  )
  let pending: Pending | undefined,
    failure: Error | undefined,
    closing = false,
    id = 0
  const frames = new Frames()
  const stop = (message = 'LSP_PROTOCOL') => {
    failure ??= new Error(message)
    pending?.reject(failure)
    pending = undefined
    if (child.pid && child.exitCode === null && child.signalCode === null && !child.killed)
      child.kill('SIGKILL')
  }
  const closed = new Promise<void>((resolve) =>
    child.once('close', (code) => {
      if (!closing || code !== 0) stop('LSP_CLOSED')
      resolve()
    }),
  )
  const timer = setTimeout(() => stop('LSP_TIMEOUT'), 6000)
  child.once('error', () => stop('LSP_START'))
  child.stdin.on('error', () => stop('LSP_CLOSED'))
  child.stdout.on('error', () => stop('LSP_CLOSED'))
  child.stdout.on('data', (data: Buffer) => {
    try {
      for (const raw of frames.push(data)) {
        pending = receive(raw, document.uri, pending)
      }
    } catch {
      stop()
    }
  })
  const send = (method: string, params: unknown, id?: number) => {
    if (failure) throw failure
    const body = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
    child.stdin.write('Content-Length: ' + body.length + '\r\n\r\n')
    child.stdin.write(body)
  }
  const request = (method: string, params: unknown) =>
    new Promise<unknown>((resolve, reject) => {
      protocol(!pending && id < 12)
      pending = { id: ++id, resolve, reject }
      send(method, params, id)
    })
  try {
    const available = capabilities(
      await request('initialize', {
        processId: null,
        rootUri: null,
        capabilities: {
          textDocument: {
            documentSymbol: { hierarchicalDocumentSymbolSupport: true },
            foldingRange: { lineFoldingOnly: true },
            formatting: {},
          },
        },
        initializationOptions: {
          provideFormatter: true,
          handledSchemas: [],
          handledSchemaProtocols: [],
          embeddedLanguages: { javascript: false, css: false },
          dataPaths: [],
        },
      }),
    )
    send('initialized', {})
    const result = await run({
      available,
      async apply(operation, text) {
        protocol(available.includes(operation) && checkText(language, text))
        send('textDocument/didOpen', {
          textDocument: { ...document, languageId: language, version: 1, text },
        })
        const params = {
          textDocument: document,
          ...(operation === 'format' ? { options: { tabSize: 2, insertSpaces: true } } : {}),
        }
        const value = await request(methods[operation][1], params)
        send('textDocument/didClose', { textDocument: document })
        return value
      },
    })
    protocol((await request('shutdown', null)) === null)
    closing = true
    send('exit', null)
    await closed
    frames.finish()
    if (failure) throw failure
    return result
  } finally {
    if (!closing) stop()
    await closed
    clearTimeout(timer)
  }
}
