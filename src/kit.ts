import { lstat, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { discoverCalc } from './calc/index.js'
import { discoverUnits } from './units/index.js'
import { discoverIcu } from './icu/index.js'
import { discoverLsp } from './lsp/index.js'
import { fromLocalTool, learned, loadTools, saveTool, type Capability } from './capability.js'
import { discoverOffice } from './office/index.js'
import { discoverPacks } from './toolpacks/index.js'
import { discoverPandoc } from './pandoc.js'
import { discoverHelp } from './help/index.js'
import { locate, programs, readUsage, type Program } from './help/recipes.js'
import { publish } from './publish.js'
import { catalog } from './catalog.js'

async function fromLocalHelp(program: Program) {
  const binary = await locate(program).catch(() => undefined)
  if (!binary) return { program, status: 'not-installed', tools: [] }
  const usage = await readUsage(program, binary).catch(() => undefined)
  if (!usage) return { program, status: 'help-unavailable', tools: [] }
  const match = await discoverHelp(program, usage).catch(() => undefined)
  if (!match) return { program, status: 'unsupported-help', tools: [] }
  const { checks, verified, sourceDigest } = match.report
  return {
    program,
    status: verified === checks.length ? 'verified' : verified ? 'partial' : 'no-match',
    checks,
    sourceDigest,
    tools: match.tools.map(fromLocalTool),
  }
}

// No shells, program names or executable arguments are derived from help text.
// Missing providers are reported, but a write error must never leave a partial kit.
export async function learnKit(
  destination: string,
  withOffice = false,
  options: { withCalc?: boolean; withUnits?: boolean; withIcu?: boolean; withLsp?: boolean } = {},
) {
  const target = resolve(destination)
  const parent = dirname(target)
  const existing = await lstat(target).catch((e) => {
    if (e.code === 'ENOENT') return undefined
    throw e
  })
  if (existing) throw new Error('OUTPUT_EXISTS: choose a new directory.')
  const { tools: packs, report } = await discoverPacks()
  const tools: Capability[] = packs.map(fromLocalTool)
  const help = []
  for (const program of programs) {
    const { tools: bindings, ...summary } = await fromLocalHelp(program)
    help.push(summary)
    tools.push(...bindings)
  }
  const pandoc = await discoverPandoc().catch(() => [])
  tools.push(...pandoc)
  const office = withOffice ? await discoverOffice() : undefined
  if (office) tools.push(...office.tools.map(fromLocalTool))
  const calc = options.withCalc ? await discoverCalc() : undefined
  if (calc) tools.push(...calc.tools.map((t) => learned({ ...t, origin: 'cli:calc' })))
  const units = options.withUnits ? await discoverUnits() : undefined
  if (units) tools.push(...units.tools.map((t) => learned({ ...t, origin: 'cli:units' })))
  const icu = options.withIcu ? await discoverIcu() : undefined
  const lsp = options.withLsp ? await discoverLsp() : undefined
  if (icu) tools.push(...icu.tools.map((t) => learned({ ...t, origin: 'cli:icu' })))
  if (lsp) tools.push(...lsp.tools.map((t) => learned({ ...t, origin: 'editor:lsp' })))
  if (!tools.length)
    throw new Error('NO_VERIFIED_TOOLS: check installed CLI programs and local samples.')
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(join(parent, '.any2mcp-kit-'))
  let published = false
  try {
    for (const tool of tools) await saveTool(stage, tool)
    const checked = await loadTools(stage)
    if (checked.length !== tools.length) throw new Error('KIT_INCOMPLETE')
    const { total, providers } = catalog(checked)
    await publish(stage, target)
    published = true
    return {
      directory: destination,
      total,
      providers,
      authorization: 'none',
      packs: report.packs,
      help,
      ...(calc ? { calc: calc.report } : {}),
      ...(units ? { units: units.report } : {}),
      ...(icu ? { icu: icu.report } : {}),
      ...(lsp ? { lsp: lsp.report } : {}),
      ...(office ? { office: office.report } : {}),
      pandoc: {
        verified: pandoc.length,
        status: pandoc.length ? 'verified' : 'unavailable-or-failed',
      },
    }
  } finally {
    if (!published) await rm(stage, { force: true, recursive: true })
  }
}
