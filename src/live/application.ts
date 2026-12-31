import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { z } from 'zod'
import { inspectEditor, verifyEditor } from '../lsp/bundle.js'
import { inspectBundle, inspectSdef } from './sdef.js'
import { discoverOffice, nativeOfficeText, nativeOfficeRows } from './native-office.js'
import { hash, nativeSource, type NativeSource } from './local.js'
import type { LiveApp, LiveTool } from './types.js'

// Discovery never executes an application or a command named by its metadata.
// Bind the public declarations and the actual provider inputs to the same pin.
export async function inspectNative(target: string) {
  const file = await realpath(resolve(target))
  const info = await inspectBundle(file)
  const office =
    info.bundle === 'org.libreoffice.script' && info.executable === 'soffice'
      ? await discoverOffice(file, 'inspect')
      : undefined
  const editor = office ? undefined : await inspectEditor(file)
  if (editor && editor.bundle !== info.bundle) throw Error('LIVE_NATIVE_BUNDLE')
  const implementation = office ?? editor
  const provider = office ? 'office' : editor ? 'lsp' : null
  const candidates = implementation?.candidates ?? []
  const digest = hash(
    JSON.stringify([info.infoDigest, provider, implementation?.digest, candidates]),
  )
  const source = nativeSource.parse({ type: 'native', file, digest })
  return { source, info, provider, candidates, office, editor }
}

export async function analyzeApplication(target: string) {
  const { source, info, provider, candidates } = await inspectNative(target)
  const dictionary = info.scripting ? await inspectSdef(source.file) : undefined
  if (info.scripting && dictionary?.infoDigest !== info.infoDigest) throw Error('LIVE_CHANGED')
  return {
    ...info,
    ...(dictionary ? { dictionary } : {}),
    sourceDigest: source.digest,
    provider,
    candidates,
    verified: [],
    next: candidates.length ? 'analyze --out' : 'live-desktop',
  }
}

export async function getNativeSource(
  target: string,
  options: {
    confirmTrials?: boolean
    confirmEdit?: boolean
    only?: string[]
    expect?: string
  },
) {
  if (!options.confirmTrials) throw Error('LIVE_CONFIRM_TRIALS')
  const { source, provider, candidates } = await inspectNative(target)
  if (options.expect !== undefined && source.digest !== options.expect) throw Error('LIVE_CHANGED')
  if (!provider || !candidates.length)
    throw Error(
      'LIVE_NATIVE_UNAVAILABLE. Inspect the app without --out or use live-desktop for a supported window.',
    )
  if (provider === 'office' && !options.confirmEdit) throw Error('LIVE_CONFIRM_EDIT')
  if (
    options.only?.length &&
    (!options.only.some((n) => candidates.includes(n)) ||
      options.only.some((n) => n !== 'native_read' && !candidates.includes(n)))
  )
    throw Error('LIVE_SCOPE')
  return source
}

export async function openApplication(
  s: NativeSource,
  serving: boolean,
  scope?: string[],
  allowEmpty = false,
): Promise<LiveApp> {
  const { info, source, provider, office, editor, candidates } = await inspectNative(s.file)
  if (source.file !== s.file || source.digest !== s.digest || !provider) throw Error('LIVE_CHANGED')
  const selected = scope?.length ? scope : undefined
  if (serving && !selected) throw Error('LIVE_SCOPE')
  const tools: LiveTool[] = []
  const outputs: NonNullable<LiveApp['exports']> = []
  const artifacts = new Map<string, Record<string, unknown>>()
  let last: Record<string, unknown> | null = null
  const witnesses: Record<string, Record<string, unknown>> = {}
  if (office) {
    const app = await discoverOffice(s.file, serving ? 'serve' : 'trial', selected)
    if (!app || app.digest !== office.digest) throw Error('LIVE_CHANGED')
    for (const name of app.actions) {
      const format = app.formats.find((f) => f.action === name)!
      const { extension, mediaType, verified } = format
      const sheet = format.family === 'calc'
      witnesses[name] = app.witness(name)
      let buffer: Buffer | undefined
      outputs.push({
        extension,
        mediaType,
        read: () => {
          if (!buffer) throw Error('LIVE_NO_EXPORT')
          return buffer
        },
      })
      const inputSchema: LiveTool['inputSchema'] = sheet
        ? { rows: nativeOfficeRows }
        : { text: nativeOfficeText }
      tools.push({
        name,
        description:
          'Create a ' +
          extension.toUpperCase() +
          (sheet
            ? ' spreadsheet using LibreOffice Calc. Supply a rectangular array of rows, each cell a plain string. No formulas or external references. The file is reopened and checked cell by cell.'
            : ' document from exact plain text using LibreOffice Writer. No URLs or paths. Checks ' +
              (verified === 'text' ? 'text by reopening the document.' : 'PDF structure only.')) +
          ' The latest export of this format is available as a session resource.',
        inputSchema,
        mutates: true,
        run: async (input) => {
          const data = sheet ? (input.rows as string[][]) : (input.text as string)
          const { bytes } = await app.convert(name, data)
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
          last = {
            action: name,
            ...detail,
            ...(sheet ? { rowCount: data.length, columnCount: data[0]!.length } : {}),
          }
          return { applied: true, ...last }
        },
      })
    }
  } else if (editor) {
    const found = await verifyEditor(s.file, editor.digest, selected)
    for (const { name, description, evidence, run } of found) {
      witnesses[name] = evidence
      tools.push({
        name,
        description,
        inputSchema: { text: z.string().min(1).max(4096) },
        mutates: false,
        run: async ({ text }) => {
          const result = await run(text as string)
          last = { action: name, ...result }
          return last
        },
      })
    }
  }
  if (!tools.length && !allowEmpty) throw Error('LIVE_NATIVE_UNVERIFIED')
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
    identity: { ...summary, sourceDigest: source.digest, candidates, witnesses },
    tools,
    exports: outputs,
    close: async () => {
      last = null
      artifacts.clear()
      outputs.length = 0
    },
  }
}
