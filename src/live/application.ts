import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { z } from 'zod'
import { discoverLsp, describeLsp, runLsp } from '../lsp/index.js'
import { address, languages, operations, version } from '../lsp/model.js'
import { inspectBundle, inspectSdef } from './sdef.js'
import { discoverOffice, nativeOfficeText } from './native-office.js'
import { hash, nativeSource, type NativeSource } from './local.js'
import type { LiveApp, LiveTool } from './types.js'

// Matching a bundle identifier never authorizes launching its executable.
// VS Code uses the existing byte-pinned built-in language servers. Writer
// additionally checks its installation and supported filters on disk.
async function identify(target: string) {
  const file = await realpath(resolve(target))
  const info = await inspectBundle(file)
  const writer =
    info.bundle === 'org.libreoffice.script' && info.executable === 'soffice'
      ? await discoverOffice(file, 'inspect')
      : undefined
  const code =
    process.platform === 'darwin' &&
    file === '/Applications/Visual Studio Code.app' &&
    info.bundle === 'com.microsoft.VSCode' &&
    info.version === version
  const provider = writer ? 'writer' : code ? 'lsp' : undefined
  const candidates =
    writer?.candidates ??
    (code ? languages.flatMap((lang) => operations.map((op) => address(lang, op).name)) : [])
  const digest = hash(JSON.stringify([info.infoDigest, provider, writer?.digest, candidates]))
  return { file, info, digest, provider, candidates, writer }
}

export async function analyzeApplication(target: string) {
  const { file, info, provider, candidates } = await identify(target)
  const dictionary = info.scripting ? await inspectSdef(file) : undefined
  if (info.scripting && dictionary?.infoDigest !== info.infoDigest) throw Error('LIVE_CHANGED')
  return {
    ...info,
    ...(dictionary ? { dictionary } : {}),
    provider: provider ?? null,
    candidates,
    verified: [],
    next: provider ? 'analyze --out' : 'live-desktop',
  }
}

export async function getNativeSource(
  target: string,
  options: {
    confirmTrials?: boolean
    confirmEdit?: boolean
    only?: string[]
  },
) {
  if (!options.confirmTrials) throw Error('LIVE_CONFIRM_TRIALS')
  const { file, digest, provider, candidates } = await identify(target)
  if (!provider || !candidates.length)
    throw Error(
      'LIVE_NATIVE_UNAVAILABLE. Inspect the app without --out or use live-desktop for a supported window.',
    )
  if (provider === 'writer' && !options.confirmEdit) throw Error('LIVE_CONFIRM_EDIT')
  if (
    options.only?.length &&
    (!options.only.some((n) => candidates.includes(n)) ||
      options.only.some((n) => n !== 'native_read' && !candidates.includes(n)))
  )
    throw Error('LIVE_SCOPE')
  return nativeSource.parse({ type: 'native', file, digest })
}

export async function openApplication(
  s: NativeSource,
  serving: boolean,
  scope?: string[],
): Promise<LiveApp> {
  const { info, file, provider, writer, candidates, digest } = await identify(s.file)
  if (file !== s.file || s.digest !== digest || !provider) throw Error('LIVE_CHANGED')
  const selected = scope?.length ? scope : undefined
  if (serving && !selected) throw Error('LIVE_SCOPE')
  const tools: LiveTool[] = []
  const outputs: NonNullable<LiveApp['exports']> = []
  const artifacts = new Map<string, Record<string, unknown>>()
  let last: Record<string, unknown> | null = null
  const evidence: unknown[] = []
  if (writer) {
    const app = await discoverOffice(file, serving ? 'serve' : 'trial', selected)
    if (!app || app.digest !== writer.digest) throw Error('LIVE_CHANGED')
    for (const name of app.actions) {
      const format = app.formats.find((x) => x.action === name)!
      const { extension, mediaType, verified } = format
      evidence.push(format)
      let buffer: Buffer | undefined
      outputs.push({
        extension,
        mediaType,
        read: () => {
          if (!buffer) throw Error('LIVE_NO_EXPORT')
          return buffer
        },
      })
      tools.push({
        name,
        description:
          'Create a ' +
          extension.toUpperCase() +
          ' document from the exact plain text using LibreOffice Writer. No URLs or paths. The latest export of this format is available as a session resource. Checks ' +
          (verified === 'text' ? 'text by reopening the document.' : 'PDF structure only.'),
        inputSchema: { text: nativeOfficeText },
        mutates: true,
        run: async ({ text }) => {
          const { bytes } = await app.convert(name, text as string)
          const detail = {
            extension,
            mediaType,
            verified,
            uri: 'live://session/export/' + extension,
            bytes: bytes.length,
            sha256: hash(bytes),
          }
          buffer = bytes
          artifacts.set(name, detail)
          last = { action: name, ...detail }
          return { applied: true, ...last }
        },
      })
    }
  } else {
    const found = await discoverLsp(selected)
    for (const { name, contract } of found.tools) {
      evidence.push(contract)
      tools.push({
        name,
        description: describeLsp(contract),
        inputSchema: { text: z.string().min(1).max(4096) },
        mutates: false,
        run: async ({ text }) => {
          const result = await runLsp(contract, { text: text as string })
          last = { action: name, ...result }
          return last
        },
      })
    }
  }
  if (!tools.length) throw Error('LIVE_NATIVE_UNVERIFIED')
  const summary = {
    bundle: info.bundle,
    version: info.version,
    provider,
    verified: tools.map((t) => t.name),
  }
  tools.unshift({
    name: 'native_read',
    description:
      'Read verified tools, the last successful result and available exports for this connection.',
    inputSchema: {},
    mutates: false,
    run: async () => ({ ...summary, last, artifacts: [...artifacts.values()] }),
  })
  return {
    identity: { ...summary, candidates, evidence },
    tools,
    exports: outputs,
    close: async () => {
      last = null
      artifacts.clear()
      outputs.length = 0
    },
  }
}
