import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

// Manifests contain data only. Do not evaluate strings as templates or scripts.
import { field, identifier, label, localOrigin, pathName } from './primitives.js'
import { reference, pointer } from './rea/schema.js'
import { calcContract, isCalcIdentity } from './calc/index.js'
import { unitsContract, isUnitsIdentity } from './units/index.js'
import { icuContract, isIcuIdentity } from './icu/index.js'
import { lspContract, isLspIdentity } from './lsp/index.js'
import { peerContract, isPeerIdentity } from './peer/index.js'
import { rpcContract, isRpcIdentity } from './rpc/index.js'
import { sheetContract } from './sheet/contract.js'
import { jsdocContract } from './jsdoc/contract.js'
import { pythonContract, isPythonIdentity } from './python/contract.js'
import { rasterContract, isRasterIdentity } from './raster/index.js'
import { wasmContract, isWasmIdentity } from './wasm/index.js'
import { helpContract, isHelpIdentity } from './help/index.js'
import { tableContract } from './table/index.js'
import { datasetContract, isDatasetIdentity } from './dataset/index.js'
import { nativeContract, isNativeIdentity } from './native/index.js'
import { specContract, isSpecIdentity } from './spec/index.js'
import { vimContract, isVimIdentity } from './vim/index.js'
import { editorContract, isEditorIdentity } from './editor/index.js'
import { graphqlContract, isGraphqlIdentity } from './graphql/index.js'
import { wizardContract } from './wizard/contract.js'
import { widgetContract } from './widget/index.js'
import { jsonContract } from './json/contract.js'
import { searchContract } from './search/index.js'
import { filterContract } from './filter/profile.js'
import { journeyContract } from './journey/index.js'
import { officeContract, isOfficeIdentity } from './office/index.js'
import { flow } from './flow-contract.js'
import { packContract, isPackIdentity } from './toolpacks/index.js'
import { desktopContract, isDesktopIdentity } from './desktop/index.js'
export { field, identifier, localOrigin, pathName } from './primitives.js'
const fields = z
  .array(field)
  .min(1)
  .max(16)
  .refine((xs) => new Set(xs.map((x) => x.name)).size === xs.length, 'Duplicate fields')

export const layout = z.strictObject({
  provider: z.literal('form'),
  form: label,
  button: label,
  output: label,
  inputs: fields,
  action: pathName,
  method: z.enum(['get', 'post']),
  labels: z.array(label).min(1).max(16),
})
export const form = layout
  .extend({
    match: identifier,
  })
  .refine(
    (v) => v.inputs.some((f) => f.name === v.match && f.min > 0),
    'Result must match a required non-empty field',
  )
const query = z.strictObject({
  provider: z.literal('openapi'),
  inputs: fields,
  outputs: fields,
  rea: reference.optional(),
})
export const formats = ['commonmark', 'gfm', 'markdown', 'html'] as const
const textField = z.tuple([
  z.strictObject({ name: z.literal('text'), min: z.literal(1), max: z.literal(4096) }),
])
const pandoc = z.strictObject({
  provider: z.literal('pandoc'),
  version: z.string().regex(/^\d+(?:\.\d+){1,4}$/),
  from: z.enum(formats),
  to: z.literal('plain'),
  inputs: textField,
  outputs: textField,
})
export const contract = z.discriminatedUnion('provider', [
  form,
  tableContract,
  calcContract,
  unitsContract,
  icuContract,
  lspContract,
  peerContract,
  sheetContract,
  jsdocContract,
  pythonContract,
  rasterContract,
  wasmContract,
  rpcContract,
  filterContract,
  searchContract,
  jsonContract,
  specContract,
  datasetContract,
  nativeContract,
  vimContract,
  editorContract,
  wizardContract,
  widgetContract,
  graphqlContract,
  query,
  pandoc,
  flow,
  packContract,
  helpContract,
  desktopContract,
  journeyContract,
  officeContract,
])
const sources = {
  calc: 'verified-calc',
  units: 'verified-units',
  icu: 'verified-icu',
  lsp: 'verified-lsp',
  peer: 'observed-peer',
  rpc: 'compiled-rpc',
  sheet: 'verified-sheet',
  jsdoc: 'documented-jsdoc',
  python: 'observed-python',
  raster: 'observed-raster',
  wasm: 'observed-wasm',
  vim: 'observed-vim',
  dataset: 'observed-dataset',
  editor: 'observed-editor',
  graphql: 'compiled-query',
  wizard: 'observed-wizard',
  widget: 'observed-widget',
  native: 'observed-appkit',
  spec: 'compiled-get',
  json: 'observed-json',
  journey: 'observed-journey',
  office: 'verified-office',
  search: 'observed-search',
  filter: 'observed-filter',
  table: 'observed-table',
  form: 'observed-submit',
  flow: 'observed-flow',
  pack: 'verified-recipe',
  help: 'verified-help',
  desktop: 'desktop-interface',
  openapi: 'documented-get',
  pandoc: 'verified-conversion',
} as const
const limits = {
  calc: 'Fixed arithmetic only, verified in the local LibreOffice Calc with synthetic temporary sheets. Decimal precision, installation and isolation settings are restricted.',
  units:
    'Fixed positive decimal conversions verified against the installed units database and independent reference values. Results are rounded and limited to the reviewed domain.',
  icu: 'Verified the registered transform with local examples. Transliterations may be ambiguous, lossy and sensitive to the installed ICU version.',
  lsp: 'Negotiated a language-server feature with a reviewed local editor and checked synthetic documents. The server and supported document subset must match.',
  peer: 'Observed a method on a trusted local MCP server and verified a held-out example. Read-only annotations cannot establish that code is safe. Approve the entry point and its dependencies separately.',
  rpc: 'Compiled an explicitly selected method from a trusted local OpenRPC document. The owner must verify read-only semantics independently.',
  sheet:
    'Inferred a column mapping from integer examples. Rebuild the permitted operations in local LibreOffice Calc and compare each cell with exact arithmetic. Workbook, engine and installation are pinned.',
  jsdoc:
    'Observed a reviewed CommonJS export using documented examples and fresh checks. Trust the full single file and the selected calculations. A separate worker is not an OS sandbox.',
  python:
    'Learned parameter order and output fields on a reviewed local Python function. Check the module and its dependencies separately. Examples cannot prove purity or correctness on other inputs.',
  raster:
    'Learned from a fixed PNG collection. Every dimension must match the PNG header. OCR is a single reader estimate. Review the source, programs and recognition results.',
  wasm: 'Inferred a numerical function from a reviewed local module and checked a held-out example. Results depend on the same module bytes and supported numeric range.',
  vim: 'Selected a fixed sequence of built-in text edits using temporary in-memory Vim buffers. Availability depends on the approved system Vim build.',
  dataset:
    'Exact lookup on one reviewed, content-bound local data file. Results are limited to the selected columns and the verified snapshot.',
  editor:
    'Selected a built-in transformation on temporary plaintext documents in a dedicated VS Code test instance. Availability depends on the installed build.',
  graphql:
    'Static local schema and fixed query. A schema cannot guarantee that a resolver is free of side effects. Use a trusted test endpoint.',
  wizard:
    'Inferred a bounded sequence from examples on an approved offline local calculator. Only observed controls and held-out inputs were checked. Review all possible actions before learning.',
  widget:
    'Control route inferred on a trusted self-contained local page. A new document or layout requires review.',
  native:
    'Replays controls of a trusted, user-supplied Swift test panel. Source code runs as the local user. No system sandbox or access to pre-existing app windows is required.',
  spec: 'Compiled a documented read operation and response paths. Import makes no requests. A fresh input and independent checks are needed to verify the application.',
  json: 'Field paths matched multiple approved GET samples and an independent example. Numbered pages cannot guarantee a consistent snapshot during concurrent changes.',
  journey:
    'Local preview and one POST per demonstration. The receipt confirms one visible field. Durable storage needs an independent check.',
  office:
    'Verified fixed text conversions or statistics against local LibreOffice with a disposable profile. Output depends on installation and fonts.',
  search:
    'Observed two local GET searches and a stable result table. Only a unique match supplies individual field values.',
  filter:
    'Selected a unique flag combination on training samples and verified a held-out input. Trust the approved filter and its dependencies. No system sandbox.',
  table:
    'Static local HTML only. A unique visible key is required. Rows and availability can change after learning.',
  help: 'Verified fixed operations against local program help and sample data. Help text alone cannot authorize new commands.',
  pack: 'Verified a fixed text recipe against an installed executable. Availability depends on this program and version.',
  desktop:
    'Desktop controls are local read-only examples. Application metadata describes supported formats and terms, not permission to invoke them.',
  flow: 'Observed a single-document action sequence. Confirmation checks one newly visible value. Browser-only state is discarded after the call.',
  form: 'One same-page form. Only the visible confirmation is checked. Persistence requires independent readback.',
  openapi:
    'Imported from an API document. Response shape is checked on each call, not business correctness.',
  pandoc: 'Discovery ran one sample against the named Pandoc version. Plain text loses formatting.',
}
const model = z.strictObject({
  version: z.literal(1),
  name: identifier,
  origin: localOrigin.or(
    z
      .string()
      .max(200)
      .regex(
        /^(?:editor:lsp|plugin:mcp|plugin:python|editor:vim|file:dataset|file:sheet|file:jsdoc|file:wasm|file:raster|editor:vscode|native:appkit|cli:[a-zA-Z][a-zA-Z0-9_]*|filter:[a-zA-Z0-9_.-]+|help:[a-zA-Z0-9_]+|desktop:[a-zA-Z0-9.-]+)$/,
      ),
  ),
  path: pathName,
  contract,
  evidence: z.strictObject({
    source: z.enum([
      'verified-calc',
      'verified-units',
      'verified-icu',
      'verified-lsp',
      'observed-peer',
      'observed-dataset',
      'compiled-rpc',
      'verified-sheet',
      'documented-jsdoc',
      'observed-python',
      'observed-raster',
      'observed-wasm',
      'observed-vim',
      'observed-editor',
      'compiled-query',
      'observed-wizard',
      'observed-widget',
      'observed-submit',
      'verified-office',
      'observed-journey',
      'observed-table',
      'observed-search',
      'observed-json',
      'observed-appkit',
      'compiled-get',
      'observed-filter',
      'documented-get',
      'verified-conversion',
      'observed-flow',
      'verified-recipe',
      'verified-help',
      'desktop-interface',
    ]),
    recordedAt: z.iso.datetime(),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    limitations: z.array(z.string().max(256)).min(1).max(8),
  }),
})
export type Capability = z.infer<typeof model>
export type FormContract = z.infer<typeof form>
export type Contract = z.infer<typeof contract>
export type Field = z.infer<typeof field>
type Spec = Pick<Capability, 'name' | 'origin' | 'path' | 'contract'>
export function fingerprint(spec: Spec) {
  const { name, origin, path, contract } = spec
  return createHash('sha256').update(JSON.stringify({ name, origin, path, contract })).digest('hex')
}
function validTarget({ name, origin, path, contract: c }: Spec) {
  switch (c.provider) {
    case 'calc':
      return origin === 'cli:calc' && isCalcIdentity(name, path, c)
    case 'units':
      return origin === 'cli:units' && isUnitsIdentity(name, path, c)
    case 'icu':
      return origin === 'cli:icu' && isIcuIdentity(name, path, c)
    case 'lsp':
      return origin === 'editor:lsp' && isLspIdentity(name, path, c)
    case 'peer':
      return origin === 'plugin:mcp' && isPeerIdentity(name, path, c)
    case 'sheet':
      return origin === 'file:sheet' && path === '/' + name && c.operation === name
    case 'jsdoc':
      return origin === 'file:jsdoc' && path === '/' + name
    case 'python':
      return origin === 'plugin:python' && path === '/' + name && isPythonIdentity(name, c)
    case 'raster':
      return origin === 'file:raster' && path === '/' + name && isRasterIdentity(name, c)
    case 'wasm':
      return origin === 'file:wasm' && path === '/' + name && isWasmIdentity(name, c)
    case 'rpc':
      return (
        localOrigin.safeParse(origin).success &&
        c.endpoint === origin + path &&
        isRpcIdentity(name, path, c)
      )
    case 'dataset':
      return origin === 'file:dataset' && path === '/' + c.operation && isDatasetIdentity(name, c)
    case 'vim':
      return origin === 'editor:vim' && path === '/' + c.operation && isVimIdentity(name, c)
    case 'editor':
      return origin === 'editor:vscode' && path === '/' + c.operation && isEditorIdentity(name, c)
    case 'graphql':
      return (
        localOrigin.safeParse(origin).success &&
        c.endpoint === origin + path &&
        isGraphqlIdentity(name, c)
      )
    case 'native':
      return origin === 'native:appkit' && path === '/' + c.operation && isNativeIdentity(name, c)
    case 'spec':
      return localOrigin.safeParse(origin).success && isSpecIdentity(name, path, c, origin)
    case 'openapi':
      return localOrigin.safeParse(origin).success && (!c.rea || c.rea.pointer === pointer(path))
    case 'office':
      return origin === 'cli:soffice' && path === '/' + c.operation && isOfficeIdentity(name, c)
    case 'journey':
      return localOrigin.safeParse(origin).success && path !== c.preview && path !== c.action
    case 'search':
      return localOrigin.safeParse(origin).success && c.action !== path
    case 'filter':
      return origin === 'filter:' + c.program && name === c.operation && path === '/' + c.operation
    case 'help':
      return origin === 'help:' + c.program && path === '/' + c.operation && isHelpIdentity(name, c)
    case 'pack':
      return origin === 'cli:' + c.pack && path === '/' + c.operation && isPackIdentity(name, c)
    case 'desktop':
      return (
        origin === 'desktop:' + c.app && path === '/' + c.operation && isDesktopIdentity(name, c)
      )
    case 'pandoc':
      return (
        origin === 'cli:pandoc' &&
        path === '/' + c.from + '/plain' &&
        name === 'pandoc_' + c.from + '_to_plain'
      )
    default:
      return localOrigin.safeParse(origin).success
  }
}
export const capability = model.refine(
  (v) =>
    v.evidence.source === sources[v.contract.provider] &&
    validTarget(v) &&
    v.evidence.fingerprint === fingerprint(v),
  'Declaration changed. Relearn the tool.',
)
export function fromLocalTool({
  name,
  contract: c,
}: {
  name: string
  contract:
    | z.infer<typeof helpContract>
    | z.infer<typeof packContract>
    | z.infer<typeof desktopContract>
    | z.infer<typeof officeContract>
}) {
  return learned({
    name,
    contract: c,
    origin:
      c.provider === 'help'
        ? 'help:' + c.program
        : c.provider === 'pack'
          ? 'cli:' + c.pack
          : c.provider === 'office'
            ? 'cli:soffice'
            : 'desktop:' + c.app,
    path: '/' + c.operation,
  })
}
export function learned(spec: Spec): Capability {
  const normalized = { ...spec, contract: contract.parse(spec.contract) }
  return capability.parse({
    ...normalized,
    version: 1,
    evidence: {
      recordedAt: new Date().toISOString(),
      source: sources[spec.contract.provider],
      fingerprint: fingerprint(normalized),
      limitations: [limits[spec.contract.provider]],
    },
  })
}
export function strings(fields: (Field & { choices?: string[] })[]) {
  return z.strictObject(
    Object.fromEntries(
      fields.map((f) => [f.name, f.choices ? z.enum(f.choices) : z.string().min(f.min).max(f.max)]),
    ),
  )
}
export async function ensureVacant(directory: string, name: string) {
  const file = join(directory, identifier.parse(name) + '.json')
  try {
    await lstat(file)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
    throw e
  }
  throw new Error('Tool already exists. Use a new name or a different --tools directory.')
}
export async function saveTool(directory: string, tool: Capability) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const path = join(directory, tool.name + '.json')
  await writeFile(path, JSON.stringify(capability.parse(tool), null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  })
  return path
}
export async function loadTools(directory: string) {
  const tools: Capability[] = []
  for (const file of (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!file.name.endsWith('.json')) continue
    if (!file.isFile()) throw new Error('Expected a regular JSON manifest')
    const value = capability.parse(JSON.parse(await readFile(join(directory, file.name), 'utf8')))
    if (file.name !== value.name + '.json') throw new Error('Manifest name must match its file')
    tools.push(value)
  }
  if (!tools.length) throw new Error('No learned tools found')
  return tools
}
