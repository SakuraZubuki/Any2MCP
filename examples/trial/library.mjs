// The host chooses grants and the reviewed pin. Never load commands, grants,
// display strings or example inputs from exported profile JSON files.
import { readFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Command } from 'commander'
import { withClient } from '../../dist/client.js'
import { loadTools } from '../../dist/capability.js'
import { catalogPin, checkPin } from '../../dist/team/contract.js'
import { maxCandidates } from '../../dist/generate/project.js'
import { requireReadOnly } from '../../dist/generate/sources.js'
import { resolveGrants } from '../../dist/grants.js'
import { trialCatalog, trialWindow } from './app.mjs'
import { demoPacks } from '../studio/permissions.mjs'
import { readers } from '../raster/task.mjs'
import { jsdocEntries } from '../jsdoc/kit.mjs'
import { sheetEntries, checkSheetContract } from '../library/sheet.mjs'
import { example, pythonModule } from '../library/validate.mjs'
import { pythonNames, pythonModules } from '../library/python.mjs'

export async function openLibrary(directory, policy, options = {}, action) {
  if (!/^[0-9a-f]{64}$/.test(policy.pin ?? '')) throw new Error('TRIAL_PIN')
  requireReadOnly({ ...policy, pin: undefined }, false)
  const grants = await resolveGrants(policy)
  const tools = grants.authorize(await loadTools(directory))
  if (!tools.length || tools.length > maxCandidates) throw new Error('TRIAL_CATALOG')
  checkPin(policy.pin, catalogPin(tools))
  // The full connection is closed before the UI starts. It only lists tools.
  const page = await withClient(directory, policy, (c) => c.listTools())
  const catalog = trialCatalog(page, maxCandidates)
  if (catalog.length !== tools.length) throw new Error('TRIAL_CATALOG')
  const scopes = new Map(),
    groups = {}
  for (const t of tools) {
    const entry = page.tools.find((e) => e.name === t.name)
    if (
      !entry ||
      entry._meta?.['any2mcp.dev/fingerprint'] !== t.evidence.fingerprint ||
      entry._meta?.['any2mcp.dev/provider'] !== t.contract.provider
    )
      throw new Error('TRIAL_CHANGED')
    const policy = grants.scope([t])
    if (policy.only?.length !== 1 || policy.only[0] !== t.name || policy.pin !== catalogPin([t]))
      throw new Error('TRIAL_SCOPE')
    const python = t.contract.provider === 'python'
    if (
      python
        ? policy.allowPython?.length !== 1 ||
          policy.allowFunction?.length !== 1 ||
          policy.allowFunction[0] !== t.name
        : policy.allowFunction?.length || policy.allowPython?.length
    )
      throw new Error('TRIAL_PYTHON_SCOPE')
    if (
      t.contract.provider === 'jsdoc'
        ? policy.allowJsdoc?.length !== 1 ||
          policy.allowExport?.length !== 1 ||
          policy.allowExport[0] !== t.contract.method ||
          grants.jsdocPaths.get(t.contract.sourceDigest) !== policy.allowJsdoc[0]
        : policy.allowJsdoc?.length || policy.allowExport?.length
    )
      throw new Error('TRIAL_JSDOC_SCOPE')
    if (
      t.contract.provider === 'sheet'
        ? policy.allowSheet?.length !== 1 ||
          policy.allowSheetTool?.length !== 1 ||
          policy.allowSheetTool[0] !== t.name ||
          grants.sheetPaths.get(t.contract.sourceDigest) !== policy.allowSheet[0]
        : policy.allowSheet?.length || policy.allowSheetTool?.length
    )
      throw new Error('TRIAL_SHEET_SCOPE')
    scopes.set(t.name, { policy, listing: { tools: [entry] } })
    groups[t.name] = t.contract.provider
  }
  const connect = (name, run) => {
    const item = scopes.get(name)
    if (!item) throw new Error('TRIAL_SCOPE')
    return withClient(directory, item.policy, (c) => run(c, item.listing))
  }
  return trialWindow(catalog, connect, { ...options, groups }, action)
}

// Only built-in example permissions and the bundled delivery plugin.
// The on-disk catalog cannot add origins, executable files or write access.
export function demoPolicy(root, pin, opts) {
  const sheets = opts.withSheet ? sheetEntries(resolve(root)) : []
  const entries = opts.withJsdoc ? jsdocEntries(resolve(root)) : []
  return {
    pin,
    allowOrigin: [],
    allowWrite: [],
    allowPack: demoPacks(),
    allowHelp: ['jq', 'python_json'],
    allowPandoc: true,
    allowIcu: true,
    allowJsdoc: [...new Set(entries.map((e) => e.file))],
    allowExport: [...new Set(entries.map((e) => e.method))],
    allowSheet: sheets.map((entry) => entry.file),
    allowSheetTool: sheets.map((entry) => entry.name),
    allowPython: opts.withPython ? [...pythonModules] : [],
    allowFunction: opts.withPython ? [...pythonNames] : [],
    allowOffice: !!opts.withOffice,
    allowCalc: !!opts.withCalc,
    allowUnits: !!opts.withUnits,
    allowLsp: opts.withLsp ? ['json', 'css', 'html'] : [],
    allowDataset: [join(root, 'packages.csv')],
    allowImages: opts.withImages ? [join(root, 'images.json')] : [],
    allowReader: opts.withImages ? [...readers] : [],
    allowPeer: [fileURLToPath(new URL('../peer/service.mjs', import.meta.url))],
    allowPeerTool: ['delivery_zone', 'freight_cost'],
  }
}

export async function demoLibrary(root, pin, opts = {}, action) {
  const directory = join(resolve(root), 'tools')
  const hints = JSON.parse(
    await readFile(new URL('../profiles/labels.json', import.meta.url), 'utf8'),
  )
  const examples = {}
  for (const { name, contract } of await loadTools(directory)) {
    if (contract.provider === 'sheet') {
      if (!opts.withSheet) throw new Error('TRIAL_SHEET_SCOPE')
      await checkSheetContract(name, contract)
    }
    if (contract.provider === 'jsdoc') {
      const entry = jsdocEntries(root).find((e) => e.name === name)
      if (
        !entry ||
        contract.method !== entry.method ||
        contract.sourceDigest !== entry.sourceDigest ||
        JSON.stringify(contract.types) !== JSON.stringify(entry.check.args.map((v) => typeof v)) ||
        contract.result !== typeof entry.check.expected
      )
        throw new Error('TRIAL_JSDOC_SCOPE')
    }
    if (contract.provider === 'python' && contract.source !== pythonModule(name))
      throw new Error('TRIAL_PYTHON_SCOPE')
    examples[name] = example({ name, provider: contract.provider })[0]
  }
  return openLibrary(
    directory,
    demoPolicy(root, pin, opts),
    { hints, examples, headless: !!action },
    action,
  )
}

const entry = process.argv[1] && (await realpath(process.argv[1]).catch(() => undefined))
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const opts = new Command()
    .option(
      '--check',
      'test the forms and one live call per provider without opening a visible window',
    )
    .description('Try a reviewed examples/library catalog in a local browser.')
    .requiredOption('--library <path>')
    .requiredOption('--pin <digest>')
    .option('--with-sheet')
    .option('--with-jsdoc')
    .option('--with-python')
    .option('--with-images')
    .option('--with-office')
    .option('--with-calc')
    .option('--with-units')
    .option('--with-lsp')
    .parse()
    .opts()
  if (opts.check) {
    const { checkLibrary } = await import('./check.mjs')
    await checkLibrary(demoLibrary, opts.library, opts.pin, opts)
  } else await demoLibrary(opts.library, opts.pin, opts)
}
