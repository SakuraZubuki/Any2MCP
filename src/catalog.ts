import { supports } from './python/contract.js'
import type { PythonSource } from './python/engine.js'
import { capability, identifier, localOrigin, type Capability } from './capability.js'

export interface Policy {
  allowOrigin: string[]
  allowWrite: string[]
  allowVim?: boolean
  allowEditor?: boolean
  allowOffice?: boolean
  allowPandoc?: boolean
  allowPack?: string[]
  allowHelp?: string[]
  allowDataset?: string[]
  allowCalc?: boolean
  allowUnits?: boolean
  allowIcu?: boolean
  allowLsp?: string[]
  allowPeer?: string[]
  allowPeerTool?: string[]
  allowPython?: string[]
  allowFunction?: string[]
  allowSheet?: string[]
  allowSheetTool?: string[]
  allowJsdoc?: string[]
  allowExport?: string[]
  allowImages?: string[]
  allowReader?: string[]
  allowWasm?: string[]
  allowRpc?: string[]
  allowNative?: string[]
  allowFilter?: string[]
  allowDesktop?: string[]
  writeJournal?: string
  only?: string[]
  team?: string
  pin?: string
  workflow?: string[]
  readback?: string[]
}

export function access(tool: Capability) {
  const spec = tool.contract
  switch (spec.provider) {
    case 'calc':
      return { flag: '--allow-calc' } as const
    case 'units':
      return { flag: '--allow-units' } as const
    case 'icu':
      return { flag: '--allow-icu' } as const
    case 'lsp':
      return { flag: '--allow-lsp', value: spec.language } as const
    case 'peer':
      return { flag: '--allow-peer-tool', value: tool.name } as const
    case 'sheet':
      return { flag: '--allow-sheet-tool', value: tool.name } as const
    case 'jsdoc':
      return { flag: '--allow-export', value: spec.method } as const
    case 'python':
      return {
        flag: '--allow-function',
        value: tool.name,
        source: spec.source === 'module' ? 'REVIEWED_PYTHON_FILE' : spec.source,
      } as const
    case 'raster':
      return {
        flag: '--allow-images',
        value: 'REVIEWED_IMAGE_COLLECTION',
        readers: spec.engines.map((e) => e.reader),
      } as const
    case 'wasm':
      return { flag: '--allow-wasm', value: 'REVIEWED_WASM_FILE' } as const
    case 'rpc':
      return { flag: '--allow-rpc', value: tool.name, origin: tool.origin } as const
    case 'dataset':
      return { flag: '--allow-dataset', value: 'REVIEWED_DATA_FILE' } as const
    case 'native':
      return { flag: '--allow-native', value: 'REVIEWED_SWIFT_FILE' } as const
    case 'filter':
      return { flag: '--allow-filter', value: 'REVIEWED_PROFILE_FILE' } as const
    case 'help':
      return { flag: '--allow-help', value: spec.program } as const
    case 'pack':
      return { flag: '--allow-pack', value: spec.pack } as const
    case 'desktop':
      return { flag: '--allow-desktop', value: spec.app } as const
    case 'vim':
      return { flag: '--allow-vim' } as const
    case 'editor':
      return { flag: '--allow-editor' } as const
    case 'office':
      return { flag: '--allow-office' } as const
    case 'pandoc':
      return { flag: '--allow-pandoc' } as const
    case 'journey':
    case 'form':
    case 'flow':
    case 'wizard':
    case 'widget':
    case 'graphql':
    case 'spec':
    case 'json':
    case 'search':
    case 'table':
    case 'openapi':
      return { flag: '--allow-origin', value: tool.origin } as const
  }
}
export function isWrite(t: Capability) {
  return (
    t.contract.provider === 'journey' ||
    t.contract.provider === 'form' ||
    t.contract.provider === 'flow'
  )
}
export function authorizedTools(
  tools: Capability[],
  policy: Policy,
  filters: ReadonlyMap<string, { programDigest: string }> = new Map(),
  native: ReadonlyMap<string, { sourceDigest: string }> = new Map(),
  datasets: ReadonlyMap<string, { sourceDigest: string; format: string }> = new Map(),
  wasm: ReadonlyMap<string, { sourceDigest: string }> = new Map(),
  peers: ReadonlyMap<string, { sourceDigest: string }> = new Map(),
  images: ReadonlyMap<string, { sourceDigest: string }> = new Map(),
  python: ReadonlyMap<string, PythonSource> = new Map(),
  jsdoc: ReadonlyMap<string, { sourceDigest: string }> = new Map(),
  sheet: ReadonlyMap<string, { sourceDigest: string }> = new Map(),
) {
  const origins = new Set(policy.allowOrigin.map((v) => localOrigin.parse(v)))
  const writes = new Set(policy.allowWrite.map((v) => identifier.parse(v)))
  const only = new Set((policy.only ?? []).map((v) => identifier.parse(v)))
  const enabled = tools
    .map((t) => capability.parse(t))
    .filter((t) => {
      const grant = access(t)
      switch (grant.flag) {
        case '--allow-pack':
          return policy.allowPack?.includes(grant.value)
        case '--allow-calc':
          return policy.allowCalc
        case '--allow-units':
          return policy.allowUnits
        case '--allow-icu':
          return policy.allowIcu
        case '--allow-lsp':
          return policy.allowLsp?.includes(grant.value)
        case '--allow-peer-tool':
          return (
            t.contract.provider === 'peer' &&
            policy.allowPeerTool?.includes(grant.value) &&
            peers.get(t.contract.sourceDigest)?.sourceDigest === t.contract.sourceDigest
          )
        case '--allow-sheet-tool':
          return (
            t.contract.provider === 'sheet' &&
            policy.allowSheetTool?.includes(t.name) &&
            sheet.get(t.contract.sourceDigest)?.sourceDigest === t.contract.sourceDigest
          )
        case '--allow-export':
          return (
            t.contract.provider === 'jsdoc' &&
            policy.allowExport?.includes(grant.value) &&
            jsdoc.get(t.contract.sourceDigest)?.sourceDigest === t.contract.sourceDigest
          )
        case '--allow-function': {
          if (t.contract.provider !== 'python' || !policy.allowFunction?.includes(grant.value))
            return false
          const source = python.get(t.contract.sourceDigest)
          return !!source && supports(source, t.contract)
        }
        case '--allow-images':
          return (
            t.contract.provider === 'raster' &&
            images.get(t.contract.sourceDigest)?.sourceDigest === t.contract.sourceDigest &&
            grant.readers.every((r) => policy.allowReader?.includes(r))
          )
        case '--allow-wasm':
          return (
            t.contract.provider === 'wasm' &&
            wasm.get(t.contract.sourceDigest)?.sourceDigest === t.contract.sourceDigest
          )
        case '--allow-rpc':
          return origins.has(grant.origin) && policy.allowRpc?.includes(grant.value)
        case '--allow-dataset': {
          if (t.contract.provider !== 'dataset') return false
          const file = datasets.get(t.contract.sourceDigest)
          return file?.sourceDigest === t.contract.sourceDigest && file.format === t.contract.format
        }
        case '--allow-native':
          return (
            t.contract.provider === 'native' &&
            native.get(t.contract.sourceDigest)?.sourceDigest === t.contract.sourceDigest
          )
        case '--allow-filter':
          return (
            t.contract.provider === 'filter' &&
            filters.get(t.contract.profileDigest)?.programDigest === t.contract.programDigest
          )
        case '--allow-help':
          return policy.allowHelp?.includes(grant.value)
        case '--allow-desktop':
          return policy.allowDesktop?.includes(grant.value)
        case '--allow-vim':
          return policy.allowVim
        case '--allow-editor':
          return policy.allowEditor
        case '--allow-office':
          return policy.allowOffice
        case '--allow-pandoc':
          return policy.allowPandoc
        case '--allow-origin':
          return origins.has(grant.value)
      }
    })
    .filter((t) => (!isWrite(t) || writes.has(t.name)) && (!only.size || only.has(t.name)))
  const names = new Set(enabled.map((t) => t.name))
  const actions = new Set(enabled.filter(isWrite).map((t) => t.name))
  for (const name of writes)
    if (!actions.has(name))
      throw new Error(
        'Write permission must refer to a web action on an allowed origin and within --only',
      )
  for (const name of only)
    if (!names.has(name))
      throw new Error('Each --only must refer to a learned tool with all required grants')
  return enabled
}

// Offline inventory. Arguments are arrays for MCP clients, never shell fragments.
export function catalog(tools: Capability[], query = '') {
  const terms = query.toLowerCase().trim().split(/\s+/)
  const entries = tools
    .map((t) => {
      const grant = access(t)
      const c = t.contract
      const effect = isWrite(t) ? 'write' : 'read'
      const args = [
        ...('origin' in grant ? ['--allow-origin', grant.origin] : []),
        ...(grant.flag === '--allow-peer-tool' ? ['--allow-peer', 'REVIEWED_MCP_ENTRY'] : []),
        ...(grant.flag === '--allow-images'
          ? grant.readers.flatMap((r) => ['--allow-reader', r])
          : []),
        ...(grant.flag === '--allow-sheet-tool' ? ['--allow-sheet', 'REVIEWED_XLSX_FILE'] : []),
        ...(grant.flag === '--allow-export' ? ['--allow-jsdoc', 'REVIEWED_JS_FILE'] : []),
        ...(grant.flag === '--allow-function' ? ['--allow-python', grant.source] : []),
        grant.flag,
        ...('value' in grant ? [grant.value] : []),
        ...(effect === 'write' ? ['--allow-write', t.name] : []),
        '--only',
        t.name,
      ]
      const outputs = 'outputs' in c ? c.outputs : [{ name: 'confirmed' }]
      return {
        name: t.name,
        provider: c.provider,
        origin: t.origin,
        effect,
        inputs: c.inputs,
        outputs,
        source: t.evidence.source,
        fingerprint: t.evidence.fingerprint,
        ...(c.provider === 'native' ||
        c.provider === 'dataset' ||
        c.provider === 'sheet' ||
        c.provider === 'jsdoc' ||
        c.provider === 'python' ||
        c.provider === 'raster' ||
        c.provider === 'wasm' ||
        c.provider === 'peer'
          ? { sourceDigest: c.sourceDigest }
          : {}),
        ...(c.provider === 'spec' || c.provider === 'graphql' || c.provider === 'rpc'
          ? { documentDigest: c.source.documentDigest }
          : {}),
        ...(c.provider === 'filter' ? { profileDigest: c.profileDigest } : {}),
        ...(c.provider === 'openapi' && c.rea ? { rea: c.rea } : {}),
        args,
      }
    })
    .filter((t) => {
      const keys = [
        t.name,
        t.provider,
        t.origin,
        t.source,
        t.effect,
        ...t.inputs.map((f) => f.name),
        ...t.outputs.map((f) => f.name),
      ]
        .join(' ')
        .toLowerCase()
      return terms.every((term) => keys.includes(term))
    })
  const providers: Record<string, number> = {}
  for (const e of entries) providers[e.provider] = (providers[e.provider] ?? 0) + 1
  return { total: tools.length, matched: entries.length, providers, tools: entries }
}
