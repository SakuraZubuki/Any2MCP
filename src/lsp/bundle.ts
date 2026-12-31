import { lstat, opendir, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { z } from 'zod'
import { parseJson } from '../strict-json.js'
import { exclusive, offline, regular, stageTypescript, withStagedServer } from './host.js'
import {
  address,
  describeOperation,
  hash,
  languages,
  methods,
  operations,
  type Language,
  type Operation,
} from './model.js'
import { replay, verifyMethods } from './probe.js'
import { checkText } from './text.js'

const mb = 1024 * 1024
const version = z
  .string()
  .max(64)
  .regex(/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/)
const extension = z.object({
  name: z.string(),
  version,
  engines: z.object({ vscode: z.string().min(1) }),
  activationEvents: z.array(z.string()).max(64),
})
const server = z.object({
  name: z.string(),
  version,
  type: z.enum(['module', 'commonjs']).default('commonjs'),
  dependencies: z.object({ 'vscode-languageserver': z.string().min(1) }),
})
const tsPackage = z.object({
  name: z.literal('typescript'),
  version,
  main: z.literal('./lib/typescript.js'),
  type: z.literal('commonjs').optional(),
  exports: z.never().optional(),
})

// Enumerate only the built-in server's own output directory. Do not resolve
// entry points from arbitrary manifest strings or load the editor's client.
async function service(app: string, language: Language) {
  const dir = join(app, 'extensions', language + '-language-features')
  const parts: [string, string][] = []
  async function part(base: string, name: string, limit: number) {
    const bytes = await regular(join(base, name), limit)
    parts.push([name, hash(bytes)])
    return bytes
  }
  const declaration = extension.parse(parseJson(await part(dir, 'package.json', 256 * 1024)))
  if (
    declaration.name !== language + '-language-features' ||
    !declaration.activationEvents.includes('onLanguage:' + language)
  )
    return
  const srv = server.parse(parseJson(await part(dir, 'server/package.json', 64 * 1024)))
  if (srv.name !== 'vscode-' + language + '-languageserver') return
  const dist = join(dir, 'server/dist/node')
  if ((await realpath(dist)) !== dist) return
  const entry = language + 'ServerMain.js'
  const chunk = new RegExp('^[0-9]{1,8}\\.' + language + 'ServerMain\\.js$')
  const names: string[] = []
  for await (const file of await opendir(dist)) {
    if (!file.isFile() || (file.name !== entry && !chunk.test(file.name)) || names.length >= 9)
      return
    names.push(file.name)
  }
  if (!names.includes(entry)) return
  const sources = new Map<string, Buffer>()
  let limit = 4 * mb
  for (const name of names.sort()) {
    const bytes = await part(dir, 'server/dist/node/' + name, limit)
    limit -= bytes.length
    sources.set(name, bytes)
  }
  let ts: { metadata: Buffer; module: Buffer } | undefined
  if (language === 'html') {
    const dep = join(app, 'extensions/node_modules')
    const metadata = await part(dep, 'typescript/package.json', 16384)
    tsPackage.parse(parseJson(metadata))
    const module = await part(dep, 'typescript/lib/typescript.js', 12 * mb)
    ts = { metadata, module }
  }
  const programDigest = hash(JSON.stringify(parts))
  const stage = async (root: string) => {
    const filename = srv.type === 'module' ? ('server.mjs' as const) : ('server.cjs' as const)
    await writeFile(join(root, 'package.json'), JSON.stringify({ type: srv.type }), exclusive)
    for (const [name, bytes] of sources)
      await writeFile(join(root, name === entry ? filename : name), bytes, exclusive)
    if (ts) await stageTypescript(root, ts.metadata, ts.module)
    return filename
  }
  return { language, serverVersion: srv.version, programDigest, stage }
}
type Service = NonNullable<Awaited<ReturnType<typeof service>>>

async function snapshot(file: string) {
  if (
    !isAbsolute(file) ||
    resolve(file) !== file ||
    !file.endsWith('.app') ||
    !(await lstat(file)).isDirectory()
  )
    return
  const app = join(await realpath(file), 'Contents/Resources/app')
  const manifest = await regular(join(app, 'package.json'), mb)
  const product = await regular(join(app, 'product.json'), mb)
  z.object({ name: z.string().min(1), version }).parse(parseJson(manifest))
  // The product may version the underlying editor separately from the app.
  const { darwinBundleIdentifier: bundle } = z
    .object({
      darwinBundleIdentifier: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,199}$/),
      version,
    })
    .parse(parseJson(product))
  const services: Service[] = []
  for (const language of languages) {
    const item = await service(app, language).catch(() => undefined)
    if (item) services.push(item)
  }
  if (!services.length) return
  const digest = hash(
    JSON.stringify([
      offline,
      hash(manifest),
      hash(product),
      services.map(({ language, programDigest }) => [language, programDigest]),
    ]),
  )
  return { bundle, digest, services }
}

// Discovery is static. A digest records change, not the trustworthiness of
// a program. Verification requires the caller's explicit approval to run it.
export async function inspectEditor(file: string) {
  const match = await snapshot(file).catch(() => undefined)
  if (!match) return
  const candidates = match.services.flatMap(({ language }) =>
    operations.map((op) => address(language, op).name),
  )
  return { bundle: match.bundle, digest: match.digest, candidates }
}

async function pinned(file: string, digest: string) {
  const match = await snapshot(file).catch(() => undefined)
  if (!match || match.digest !== digest) throw new Error('LSP_CHANGED')
  return match.services
}

type Tool = {
  name: string
  description: string
  evidence: Record<string, unknown>
  run: (text: string) => Promise<Record<string, string>>
}

function tool(
  file: string,
  digest: string,
  { language, serverVersion, programDigest }: Service,
  operation: Operation,
  witnessDigest: string,
): Tool {
  return {
    name: address(language, operation).name,
    description: describeOperation({ language, operation }),
    evidence: {
      language,
      operation,
      method: methods[operation][1],
      serverVersion,
      programDigest,
      witnessDigest,
      probes: 2,
    },
    async run(text: string) {
      if (typeof text !== 'string' || !checkText(language, text)) throw new Error('LSP_INPUT')
      const current = (await pinned(file, digest)).find((x) => x.language === language)
      if (!current || current.programDigest !== programDigest) throw new Error('LSP_CHANGED')
      return withStagedServer(language, current.stage, async (session) => {
        const value = await replay(session, { language, operation, witnessDigest }, text)
        return { [operation === 'format' ? 'text' : 'result']: value }
      })
    },
  }
}

export async function verifyEditor(file: string, digest: string, only?: string[]): Promise<Tool[]> {
  const tools: Tool[] = []
  for (const item of await pinned(file, digest)) {
    const { language } = item
    const selected = operations.filter((op) => !only || only.includes(address(language, op).name))
    if (!selected.length) continue
    const proofs = await withStagedServer(language, item.stage, (session) =>
      verifyMethods(session, language, selected),
    ).catch(() => [])
    for (const { operation, witnessDigest } of proofs)
      tools.push(tool(file, digest, item, operation, witnessDigest))
  }
  return tools
}
