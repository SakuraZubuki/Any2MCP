import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { identifier, label } from '../primitives.js'

export const demoApp = 'org.any2mcp.MeasureDesk'
const appID = z
  .string()
  .max(180)
  .regex(/^[a-zA-Z][a-zA-Z0-9-]*(?:\.[a-zA-Z0-9-]+)+$/)
const controlID = z.enum(['characters', 'words', 'lines', 'bytes'])
const uti = z
  .string()
  .max(160)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/)

const descriptor = z.strictObject({
  app: appID,
  version: label,
  controls: z.array(z.strictObject({ id: controlID, title: label })).max(32),
  types: z
    .array(z.strictObject({ type: uti, role: z.enum(['Editor', 'Viewer', 'Shell']) }))
    .max(2048),
  commands: z
    .array(
      z.strictObject({
        name: label,
        parameters: z.string().max(2048),
        returns: label,
      }),
    )
    .max(512),
  result: z
    .string()
    .regex(/^\d{1,10}$/)
    .optional(),
})
const input = z.strictObject({
  name: identifier,
  min: z.literal(1),
  max: z.literal(4096),
  choices: z.array(z.string().min(1).max(160)).min(1).max(512).optional(),
})
const output = { name: 'result', min: 1, max: 4096 } as const
export const desktopContract = z
  .strictObject({
    provider: z.literal('desktop'),
    app: appID,
    version: label,
    operation: z.union([controlID, z.enum(['document_role', 'command_help'])]),
    source: z.enum(['control', 'document', 'dictionary']),
    signature: z.string().regex(/^[a-f0-9]{64}$/),
    inputs: z.tuple([input]),
    outputs: z.tuple([
      z.strictObject({ name: z.literal('result'), min: z.literal(1), max: z.literal(4096) }),
    ]),
  })
  .refine((c) => {
    const f = c.inputs[0]
    if (c.app === demoApp)
      return (
        c.source === 'control' &&
        controlID.safeParse(c.operation).success &&
        f.name === 'text' &&
        !f.choices
      )
    if (!f.choices || new Set(f.choices).size !== f.choices.length) return false
    return c.source === 'document'
      ? c.operation === 'document_role' && f.name === 'uti'
      : c.source === 'dictionary' && c.operation === 'command_help' && f.name === 'command'
  }, 'Unsupported desktop operation')

type DesktopContract = z.infer<typeof desktopContract>
type DesktopTool = { name: string; contract: DesktopContract }
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
function toolName(app: string, operation: string) {
  const vendor =
    app.startsWith('com.apple.') && app.length <= 30
      ? app.slice('com.apple.'.length).toLowerCase().replace(/[.-]/g, '_')
      : 'app_' + hash(app).slice(0, 12)
  const slug = app === demoApp ? 'measuredesk' : vendor
  return identifier.parse('desktop_' + slug + '_' + operation)
}
export function isDesktopIdentity(name: string, contract: DesktopContract) {
  return (
    desktopContract.safeParse(contract).success &&
    name === toolName(contract.app, contract.operation)
  )
}
export function describeDesktop(contract: DesktopContract) {
  switch (contract.source) {
    case 'control':
      return 'Count ' + contract.operation + ' in text using the local MeasureDesk AppKit control.'
    case 'document':
      return 'Look up the declared document role for a type identifier in ' + contract.app + '.'
    case 'dictionary':
      return (
        'Read a command signature from the ' +
        contract.app +
        ' scripting dictionary. No command is sent.'
      )
  }
}

// Pure compilation also runs in CI without a WindowServer or Apple SDK.
export function compileDesktop(raw: unknown) {
  const data = descriptor.parse(raw)
  const { app, version, types, commands, controls } = data
  if (app === demoApp ? types.length || commands.length : controls.length)
    throw new Error('Desktop source mismatch')
  const signature = hash({ app, version, types, commands, controls })
  const tools: DesktopTool[] = []
  function add(
    source: DesktopContract['source'],
    operation: DesktopContract['operation'],
    name: string,
    choices?: string[],
  ) {
    const f = { name, min: 1, max: 4096, ...(choices ? { choices } : {}) }
    const contract = desktopContract.parse({
      provider: 'desktop',
      app,
      version,
      source,
      operation,
      signature,
      inputs: [f],
      outputs: [output],
    })
    tools.push({ name: toolName(app, operation), contract })
  }
  if (new Set(controls.map((c) => c.id)).size !== controls.length)
    throw new Error('Ambiguous desktop controls')
  for (const c of controls) add('control', c.id, 'text')
  const identifiers = [...new Set(types.map((item) => item.type))].sort()
  if (identifiers.length > 0) add('document', 'document_role', 'uti', identifiers)
  const names = commands
    .map((c) => c.name)
    .filter((name, i, all) => all.indexOf(name) === i && all.lastIndexOf(name) === i)
    .sort()
  if (names.length) add('dictionary', 'command_help', 'command', names)
  const report = {
    app,
    version,
    available: true,
    verifiedControls: controls.length,
    documentTypes: identifiers.length,
    commandNames: names.length,
    ambiguousCommands: commands.length - names.length,
    tools: tools.map((t) => t.name),
  }
  return { tools, report }
}

const helper = fileURLToPath(new URL('../../examples/desktop/MeasureDesk.swift', import.meta.url))
function invoke(
  program: '/usr/bin/xcode-select' | '/usr/bin/swift',
  args: string[],
  stdin: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      program,
      args,
      {
        encoding: 'utf8',
        timeout: 25000,
        maxBuffer: 1024 * 1024,
        shell: false,
        env: { PATH: '/usr/bin:/bin', HOME: homedir(), TMPDIR: tmpdir(), LANG: 'en_US.UTF-8' },
      },
      (err, out) => {
        if (err)
          reject(
            new Error(
              'Desktop helper unavailable. Verify the exact bundle ID, macOS developer tools and GUI session.',
            ),
          )
        else resolve(out)
      },
    )
    child.stdin?.on('error', () => reject(new Error('Desktop helper did not accept input')))
    child.stdin?.end(stdin)
  })
}
async function inspect(app: string, control?: { action: string; text: string }) {
  appID.parse(app)
  if (process.platform !== 'darwin') throw new Error('Desktop discovery currently requires macOS.')
  // The Swift shim can request an installation when developer tools are absent.
  await invoke('/usr/bin/xcode-select', ['-p'], '')
  const data = descriptor.parse(
    JSON.parse(await invoke('/usr/bin/swift', [helper], JSON.stringify({ app, ...control }))),
  )
  if (data.app !== app) throw new Error('Unexpected application identity')
  return data
}
export async function discoverDesktop(app: string) {
  appID.parse(app)
  try {
    return compileDesktop(await inspect(app))
  } catch (e) {
    return {
      tools: [] as DesktopTool[],
      report: {
        app,
        available: false,
        reason:
          e instanceof z.ZodError
            ? 'Unsupported desktop metadata shape'
            : e instanceof Error
              ? e.message
              : 'Desktop unavailable',
      },
    }
  }
}

export async function runDesktop(contract: DesktopContract, args: Record<string, string>) {
  const current = desktopContract.parse(contract)
  const f = current.inputs[0]
  const input = z.strictObject({ [f.name]: z.string().min(f.min).max(f.max) }).parse(args)[f.name]!
  if (f.choices && !f.choices.includes(input)) throw new Error('Unrecognized desktop argument')
  const data = await inspect(
    current.app,
    current.source === 'control' ? { action: current.operation, text: input } : undefined,
  )
  const fresh = compileDesktop(data).tools.find((t) => t.contract.operation === current.operation)
  if (!fresh || !isDeepStrictEqual(fresh.contract, current))
    throw new Error('Desktop contract changed. Relearn this app.')
  if (current.source === 'control') return { result: z.string().regex(/^\d+$/).parse(data.result) }
  if (current.source === 'document') {
    const roles = data.types.filter((t) => t.type === input).map((t) => t.role)
    return { result: [...new Set(roles)].sort().join(', ') }
  }
  const item = data.commands.find((c) => c.name === input)
  if (!item) throw new Error('Missing scripting term')
  return { result: item.name + '(' + item.parameters + ') → ' + item.returns }
}
