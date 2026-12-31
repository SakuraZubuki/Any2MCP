import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { z } from 'zod'
import type { Capability } from '../capability.js'
import { identifier } from '../primitives.js'
import { access, isWrite, type Policy } from '../catalog.js'
import { observation } from '../readback/contract.js'
import { workflowDefinition } from '../workflows/index.js'

const key = z
  .string()
  .max(127)
  .refine((v) => {
    const parts = v.split('.')
    return parts.length === 2 && parts.every((s) => identifier.safeParse(s).success)
  })
const role = z.strictObject({
  tools: z.array(identifier).min(1).max(64),
  receives: z
    .array(key)
    .max(128)
    .refine((v) => v.length === new Set(v).size),
})
const contract = z.strictObject({
  version: z.literal(1),
  roles: z
    .record(identifier, role)
    .refine((r) => Object.keys(r).length >= 2 && Object.keys(r).length <= 8),
  workflow: workflowDefinition,
  readback: observation.optional(),
})
const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
export function catalogPin(tools: Capability[], journal?: string) {
  return hash([
    tools.some(isWrite) && journal !== undefined ? resolve(journal) : null,
    tools
      .map((t) => [t.name, t.evidence.fingerprint] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  ])
}
export function checkPin(wanted: string | undefined, actual: string) {
  if (wanted !== undefined && wanted !== actual)
    throw new Error('TEAM_REVISION_CHANGED: review the assigned tools and plan again.')
}

export function restrict(
  tools: Capability[],
  policy: Policy,
  profiles: Map<string, string>,
  nativeFiles: Map<string, string>,
  datasetFiles = new Map<string, string>(),
  wasmFiles = new Map<string, string>(),
  peerFiles = new Map<string, string>(),
  imageFiles = new Map<string, string>(),
  pythonFiles = new Map<string, string>(),
  jsdocFiles = new Map<string, string>(),
  sheetFiles = new Map<string, string>(),
): Policy {
  const names = tools.map((t) => t.name)
  const subset: Policy = {
    allowOrigin: [],
    allowWrite: [],
    only: names,
    pin: catalogPin(tools, policy.writeJournal),
  }
  function add(values: string[], value: string) {
    if (!values.includes(value)) values.push(value)
  }
  for (const tool of tools) {
    if (isWrite(tool)) {
      subset.allowWrite.push(tool.name)
      if (policy.writeJournal !== undefined) subset.writeJournal = policy.writeJournal
    }
    const grant = access(tool)
    switch (grant.flag) {
      case '--allow-calc':
        subset.allowCalc = true
        break
      case '--allow-units':
        subset.allowUnits = true
        break
      case '--allow-icu':
        subset.allowIcu = true
        break
      case '--allow-lsp':
        add((subset.allowLsp ??= []), grant.value)
        break
      case '--allow-peer-tool': {
        const entry = tool.contract.provider === 'peer' && peerFiles.get(tool.contract.sourceDigest)
        if (!entry) throw new Error('TEAM_MISSING_PEER')
        add((subset.allowPeer ??= []), entry)
        add((subset.allowPeerTool ??= []), grant.value)
        break
      }
      case '--allow-rpc':
        add(subset.allowOrigin, grant.origin)
        add((subset.allowRpc ??= []), grant.value)
        break
      case '--allow-sheet-tool': {
        const file =
          tool.contract.provider === 'sheet' && sheetFiles.get(tool.contract.sourceDigest)
        if (!file) throw new Error('TEAM_MISSING_SHEET')
        add((subset.allowSheet ??= []), file)
        add((subset.allowSheetTool ??= []), grant.value)
        break
      }
      case '--allow-export': {
        const file =
          tool.contract.provider === 'jsdoc' && jsdocFiles.get(tool.contract.sourceDigest)
        if (!file) throw new Error('TEAM_MISSING_JSDOC')
        add((subset.allowJsdoc ??= []), file)
        add((subset.allowExport ??= []), grant.value)
        break
      }
      case '--allow-function': {
        const entry =
          tool.contract.provider === 'python' && pythonFiles.get(tool.contract.sourceDigest)
        if (!entry) throw new Error('TEAM_MISSING_PYTHON')
        add((subset.allowPython ??= []), entry)
        add((subset.allowFunction ??= []), grant.value)
        break
      }
      case '--allow-images': {
        const file =
          tool.contract.provider === 'raster' && imageFiles.get(tool.contract.sourceDigest)
        if (!file) throw new Error('TEAM_MISSING_IMAGES')
        add((subset.allowImages ??= []), file)
        for (const reader of grant.readers) add((subset.allowReader ??= []), reader)
        break
      }
      case '--allow-wasm': {
        const file = tool.contract.provider === 'wasm' && wasmFiles.get(tool.contract.sourceDigest)
        if (!file) throw new Error('TEAM_MISSING_WASM')
        add((subset.allowWasm ??= []), file)
        break
      }
      case '--allow-origin':
        add(subset.allowOrigin, grant.value)
        break
      case '--allow-pack':
        add((subset.allowPack ??= []), grant.value)
        break
      case '--allow-help':
        add((subset.allowHelp ??= []), grant.value)
        break
      case '--allow-desktop':
        add((subset.allowDesktop ??= []), grant.value)
        break
      case '--allow-vim':
        subset.allowVim = true
        break
      case '--allow-editor':
        subset.allowEditor = true
        break
      case '--allow-office':
        subset.allowOffice = true
        break
      case '--allow-pandoc':
        subset.allowPandoc = true
        break
      case '--allow-dataset': {
        const file =
          tool.contract.provider === 'dataset' && datasetFiles.get(tool.contract.sourceDigest)
        if (!file) throw new Error('TEAM_MISSING_DATASET')
        add((subset.allowDataset ??= []), file)
        break
      }
      case '--allow-native': {
        const file =
          tool.contract.provider === 'native' && nativeFiles.get(tool.contract.sourceDigest)
        if (!file) throw new Error('TEAM_MISSING_NATIVE_SOURCE')
        add((subset.allowNative ??= []), file)
        break
      }
      case '--allow-filter': {
        const file =
          tool.contract.provider === 'filter' && profiles.get(tool.contract.profileDigest)
        if (!file) throw new Error('TEAM_MISSING_PROFILE')
        add((subset.allowFilter ??= []), file)
        break
      }
      default: {
        const exhaustive: never = grant
        throw new Error('TEAM_UNSUPPORTED_PROVIDER')
      }
    }
  }
  return subset
}

type Graph = z.infer<typeof workflowDefinition>
function transfers(workflow: Graph, assignments: Map<string, string>) {
  const owners = new Map(workflow.steps.map((s) => [s.id, assignments.get(s.tool)!]))
  if (owners.size !== workflow.steps.length) throw new Error('TEAM_DUPLICATE_STEP')
  // Each role must name exactly the fields crossing into it. Locally generated
  // outputs and reviewed enum constants do not cross role boundaries.
  const incoming = new Map<string, Set<string>>()
  for (const { id, args } of workflow.steps) {
    const owner = owners.get(id)!
    const sources = incoming.get(owner) ?? new Set()
    for (const source of Object.values(args)) {
      if (typeof source !== 'string' || owners.get(source.split('.')[0]!) === owner) continue
      sources.add(source)
    }
    incoming.set(owner, sources)
  }
  return incoming
}

function observerSources(rule: z.infer<typeof observation>, last: Graph['steps'][number]) {
  const refs = Object.values(rule.lookup).map((arg) => {
    const ref = last.args[arg]
    if (typeof ref !== 'string') throw new Error('TEAM_READBACK_WIRING')
    return ref
  })
  return new Set(refs)
}

export function draftTeam(file: string, raw: unknown, authorized: Capability[], check?: unknown) {
  const parsed = workflowDefinition.safeParse(raw)
  if (!parsed.success) throw new Error('TEAM_INVALID_WORKFLOW')
  const workflow = parsed.data
  const tools = new Map(authorized.map((t) => [t.name, t]))
  const roles = new Map<string, z.infer<typeof role>>()
  const groups = new Map<string, string>()
  const assignments = new Map<string, string>()
  const name = basename(file, '.json').replaceAll('-', '_')
  if (!identifier.safeParse(name).success) throw new Error('TEAM_INVALID_NAME')
  for (const step of workflow.steps) {
    if (assignments.has(step.tool)) continue
    const tool = tools.get(step.tool)
    if (!tool) throw new Error('TEAM_MISSING_GRANT')
    if (tool.name === name) throw new Error('TEAM_UNUSED_OR_SHADOWED_TOOL')
    const effect = isWrite(tool) ? 'write' : 'read'
    const c = tool.contract
    const source =
      c.provider === 'native' ||
      c.provider === 'dataset' ||
      c.provider === 'sheet' ||
      c.provider === 'jsdoc' ||
      c.provider === 'python' ||
      c.provider === 'raster' ||
      c.provider === 'wasm' ||
      c.provider === 'peer'
        ? c.sourceDigest
        : c.provider === 'filter'
          ? c.profileDigest
          : c.provider === 'lsp'
            ? c.language
            : tool.origin
    const key = JSON.stringify([effect, c.provider, source])
    let owner = groups.get(key)
    if (!owner) {
      owner = effect + '_' + tool.contract.provider + '_' + (groups.size + 1)
      groups.set(key, owner)
      roles.set(owner, { tools: [], receives: [] })
    }
    roles.get(owner)!.tools.push(step.tool)
    assignments.set(step.tool, owner)
  }
  if (groups.size < 2 || groups.size > 8) throw new Error('TEAM_REQUIRES_2_TO_8_GROUPS')
  for (const [owner, sources] of transfers(workflow, assignments))
    roles.get(owner)!.receives = [...sources]
  let readback
  if (check !== undefined) {
    const last = workflow.steps.at(-1)!
    const rule = observation
      .extend({ version: z.literal(1), action: z.literal(last.tool) })
      .safeParse(check)
    if (!rule.success || !last.write) throw new Error('TEAM_READBACK_WIRING')
    const { version, action, ...observationRule } = rule.data
    readback = observationRule
    if (groups.size >= 8 || assignments.has(readback.observer))
      throw new Error('TEAM_READBACK_SEPARATION')
    roles.set('checker', {
      tools: [readback.observer],
      receives: [...observerSources(readback, last)],
    })
  }
  return contract.parse({
    version: 1,
    roles: Object.fromEntries(roles),
    workflow,
    ...(readback ? { readback } : {}),
  })
}

export async function assignTeam(
  file: string,
  authorized: Capability[],
  policy: Policy,
  profiles: Map<string, string>,
  nativeFiles = new Map<string, string>(),
  proposed?: string,
  datasetFiles = new Map<string, string>(),
  wasmFiles = new Map<string, string>(),
  peerFiles = new Map<string, string>(),
  imageFiles = new Map<string, string>(),
  pythonFiles = new Map<string, string>(),
  jsdocFiles = new Map<string, string>(),
  sheetFiles = new Map<string, string>(),
) {
  const raw = proposed ?? (await readFile(file, 'utf8'))
  let data: unknown
  try {
    data = JSON.parse(raw, (key, value) => {
      if (key === '__proto__') throw new Error()
      return value
    })
  } catch {
    throw new Error('TEAM_INVALID')
  }
  const parsed = contract.safeParse(data)
  const name = basename(file, '.json').replaceAll('-', '_')
  if (!parsed.success || !identifier.safeParse(name).success) throw new Error('TEAM_INVALID')
  const { workflow, roles, readback } = parsed.data
  const revision = hash([name, parsed.data])
  const allowed = new Map(authorized.map((t) => [t.name, t]))
  const assignments = new Map<string, string>()
  const members = new Map<string, { tools: Capability[]; receives: string[]; policy: Policy }>()
  const used = new Set(workflow.steps.map((s) => s.tool))
  if (readback) {
    if (!policy.writeJournal?.trim()) throw new Error('TEAM_READBACK_REQUIRES_JOURNAL')
    if (used.has(readback.observer)) throw new Error('TEAM_READBACK_SEPARATION')
    used.add(readback.observer)
  }
  for (const [owner, role] of Object.entries(roles)) {
    const tools = role.tools.map((tool) => {
      if (assignments.has(tool)) throw new Error('TEAM_DUPLICATE_ASSIGNMENT')
      if (!used.has(tool) || tool === name) throw new Error('TEAM_UNUSED_OR_SHADOWED_TOOL')
      const capability = allowed.get(tool)
      if (!capability) throw new Error('TEAM_MISSING_GRANT')
      assignments.set(tool, owner)
      return capability
    })
    members.set(owner, {
      tools,
      receives: role.receives,
      policy: restrict(
        tools,
        policy,
        profiles,
        nativeFiles,
        datasetFiles,
        wasmFiles,
        peerFiles,
        imageFiles,
        pythonFiles,
        jsdocFiles,
        sheetFiles,
      ),
    })
  }
  if (assignments.size !== used.size) throw new Error('TEAM_UNASSIGNED_TOOL')
  const incoming = transfers(workflow, assignments)
  if (readback) {
    const last = workflow.steps.at(-1)!
    const observer = assignments.get(readback.observer)!
    const writer = assignments.get(last.tool)!
    if (
      !last.write ||
      !isWrite(allowed.get(last.tool)!) ||
      isWrite(allowed.get(readback.observer)!) ||
      members.size < 3 ||
      members.get(observer)!.tools.length !== 1 ||
      members.get(writer)!.tools.length !== 1
    )
      throw new Error('TEAM_READBACK_SEPARATION')
    if (
      last.args.requestId !== 'input.requestId' ||
      workflow.outputs.delivery !== last.id + '.delivery' ||
      Object.values(workflow.outputs).some((ref) => !ref.startsWith(last.id + '.'))
    )
      throw new Error('TEAM_READBACK_WIRING')
    for (const step of workflow.steps)
      for (const [arg, ref] of Object.entries(step.args))
        if (ref === 'input.requestId' && (step !== last || arg !== 'requestId'))
          throw new Error('TEAM_READBACK_WIRING')
    // Only key fields cross into the observer. The coordinator compares all
    // other expected fields locally against what the observer actually found.
    incoming.set(observer, observerSources(readback, last))
  }
  for (const [owner, { receives }] of members) {
    const actual = incoming.get(owner)
    if (!actual || actual.size !== receives.length || !receives.every((ref) => actual.has(ref)))
      throw new Error('TEAM_FIELD_SCOPE: review incoming fields for ' + owner)
  }
  const pin = hash([
    revision,
    Array.from(members, ([owner, m]) => [owner, m.policy.pin]),
    policy.writeJournal !== undefined,
  ])
  checkPin(policy.pin, pin)
  return { name, pin, members, workflow, assignments, readback }
}

export type Team = Awaited<ReturnType<typeof assignTeam>>
