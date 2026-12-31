import { createHash } from 'node:crypto'
import type { Capability, Field } from '../capability.js'
import { isWrite } from '../catalog.js'

// The schema parser gives stable object ordering. Keep array order, which can change replay.
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
type Parameter = Field & { choices?: string[] }
type Direction = 'inputs' | 'outputs'
type Detail = Record<string, string | number | boolean | null>
const effect = (tool: Capability) => (isWrite(tool) ? 'write' : 'read')

function fields(tool: Capability, direction: Direction): Parameter[] {
  const c = tool.contract
  if (direction === 'inputs') return c.inputs
  if ('outputs' in c) return c.outputs
  // The web providers return one string, always named "confirmed".
  return [{ name: 'confirmed', min: 0, max: 4096 }]
}

function subset(a: Parameter, b: Parameter) {
  if (a.choices)
    return a.choices.every((item) =>
      b.choices ? b.choices.includes(item) : item.length >= b.min && item.length <= b.max,
    )
  return !b.choices && a.min >= b.min && a.max <= b.max
}

// All current parameters are required and unknown keys are rejected. The input
// domain may grow, while the output domain must stay inside the old one.
function compatible(previous: Capability, next: Capability, direction: Direction) {
  const old = fields(previous, direction)
  const fresh = fields(next, direction)
  return (
    old.length === fresh.length &&
    old.every((a) => {
      const b = fresh.find((f) => f.name === a.name)
      return b !== undefined && (direction === 'inputs' ? subset(a, b) : subset(b, a))
    })
  )
}

function snapshot(tool: Capability) {
  const { recordedAt: _, ...evidence } = tool.evidence
  return { ...tool, evidence }
}
export function summarize(tools: Capability[]) {
  return { count: tools.length, digest: digest(tools.map(snapshot)) }
}

// Only publish the shape of parameters. UI text, route segments, options,
// and arbitrary notes can contain application data. Never dump raw objects.
function details(tool: Capability | undefined): Detail {
  if (!tool) return {}
  const c = tool.contract
  const d: Detail = {
    'target.provider': c.provider,
    'target.origin': tool.origin,
    'target.pathDigest': digest(tool.path),
    effect: effect(tool),
    'evidence.source': tool.evidence.source,
    'evidence.limitationsDigest': digest(tool.evidence.limitations),
    'evidence.fingerprint': tool.evidence.fingerprint,
  }
  for (const direction of ['inputs', 'outputs'] as const) {
    for (const f of fields(tool, direction)) {
      const prefix = direction + '.' + f.name
      d[prefix + '.min'] = f.min
      d[prefix + '.max'] = f.max
      if (f.choices) {
        d[prefix + '.choiceCount'] = f.choices.length
        d[prefix + '.choicesDigest'] = digest(f.choices)
      }
    }
  }
  if ('programDigest' in c && 'recipeDigest' in c) {
    d['binary.programDigest'] = c.programDigest
    d['binary.recipeDigest'] = c.recipeDigest
    if ('evidence' in c) d['evidence.helpDigest'] = digest(c.evidence)
  }
  switch (c.provider) {
    case 'office':
      d['binary.programDigest'] = c.programDigest
      d['binary.registryDigest'] = c.registryDigest
      d['binary.version'] = c.version
      d['binary.operation'] = c.operation
      d['binary.filtersDigest'] = digest([c.sourceFilter, c.targetFilter])
      break
    case 'journey':
      d['target.previewDigest'] = digest(c.preview)
      d['target.actionDigest'] = digest(c.action)
      d['ui.workflowDigest'] = digest([
        c.labels,
        c.reviewButton,
        c.confirmButton,
        c.output,
        c.entryHash,
        c.reviewHash,
        c.receiptHash,
      ])
      d['check.match'] = c.match
      d['evidence.demonstrations'] = c.demonstrations
      break
    case 'form':
      d['target.method'] = c.method
      d['target.actionDigest'] = digest(c.action)
      d['ui.formDigest'] = digest(c.form)
      d['ui.buttonDigest'] = digest(c.button)
      d['ui.labelsDigest'] = digest(c.labels)
      d['ui.outputDigest'] = digest(c.output)
      d['check.match'] = c.match
      break
    case 'flow':
      d['evidence.demonstrations'] = c.demonstrations
      d['check.reload'] = c.result.reload
      d['check.tag'] = c.result.tag
      d['check.match'] = c.result.match
      d['target.postDigest'] = c.post === null ? 'none' : digest(c.post)
      for (const f of c.inputs) {
        const key = 'ui.fields.' + f.name + '.'
        d[key + 'kind'] = f.kind
        d[key + 'locator'] = f.locator
        d[key + 'captionDigest'] = digest(f.caption)
        if (f.options) d[key + 'optionsDigest'] = digest(f.options)
      }
      for (const [i, s] of c.steps.entries()) {
        const key = 'ui.steps.' + (i + 1) + '.'
        d[key + 'action'] = s.action
        if (s.action === 'click') {
          d[key + 'kind'] = s.kind
          d[key + 'buttonDigest'] = digest(s.button)
          if (s.form) {
            d[key + 'method'] = s.form.method
            d[key + 'pathDigest'] = digest(s.form.path)
          }
        } else d[key + 'field'] = s.name
      }
      break
    case 'pandoc':
      d['binary.version'] = c.version
      d['target.from'] = c.from
      d['target.to'] = c.to
      break
    case 'desktop':
      d['desktop.version'] = /^\d+(?:\.\d+)*$/.test(c.version) ? c.version : digest(c.version)
      d['desktop.signature'] = c.signature
      d['target.interface'] = c.source
      d['target.operation'] = c.operation
      break
    case 'filter':
      d['binary.profileDigest'] = c.profileDigest
      d['binary.programDigest'] = c.programDigest
      d['binary.selectionDigest'] = digest(c.selected)
      d['evidence.helpDigest'] = c.helpDigest
      d['evidence.training'] = c.training
      d['evidence.heldOut'] = c.heldOut
      break
    case 'search':
      d['target.actionDigest'] = digest(c.action)
      d['ui.formDigest'] = digest([c.form, c.button, c.labels, c.types, c.required])
      d['ui.columnsDigest'] = digest(c.columns)
      d['ui.headingsDigest'] = digest(c.headings ?? c.columns.map((i) => i.header))
      d['ui.captionDigest'] = digest(c.caption)
      break
    case 'table':
      if (c.projection) d['ui.projectionDigest'] = digest(c.projection)
      if ('cards' in c && c.cards) d['ui.cardsDigest'] = digest(c.cards)
      d['ui.columnsDigest'] = digest(c.columns)
      d['ui.headingsDigest'] = digest(c.headings ?? c.columns.map((i) => i.header))
      d['ui.captionDigest'] = digest(c.caption)
      d['target.key'] = c.key
      break
    case 'peer':
      d['binary.programDigest'] = c.sourceDigest
      d['peer.serverDigest'] = digest(c.server)
      d['peer.operationDigest'] = digest(c.operation)
      d['peer.schemaDigest'] = c.schemaDigest
      d['evidence.demonstrations'] = c.training + c.heldOut
      break
    case 'lsp':
      d['binary.programDigest'] = c.programDigest
      d['binary.version'] = c.version
      d['target.language'] = c.language
      d['binary.operation'] = c.operation
      d['check.witnessDigest'] = c.witnessDigest
      break
    case 'calc':
      d['binary.operation'] = c.operation
      d['binary.registryDigest'] = c.registryDigest
      d['binary.programDigest'] = c.programDigest
      d['binary.version'] = c.version
      d['check.formulaDigest'] = c.formulaDigest
      d['check.isolationDigest'] = c.isolationDigest
      d['evidence.demonstrations'] = c.samples + c.heldOut
      break
    case 'units':
      d['binary.operation'] = c.operation
      d['binary.registryDigest'] = c.registryDigest
      d['binary.programDigest'] = c.programDigest
      d['binary.version'] = c.version
      d['check.recipeDigest'] = c.recipeDigest
      d['evidence.demonstrations'] = c.samples + c.heldOut
      break
    case 'icu':
      d['binary.operation'] = c.operation
      d['binary.registryDigest'] = c.registryDigest
      d['binary.version'] = c.version
      d['evidence.demonstrations'] = c.samples + c.heldOut
      break
    case 'sheet':
      d['binary.programDigest'] = c.programDigest
      d['binary.registryDigest'] = c.registryDigest
      d['binary.bridgeDigest'] = c.engineDigest
      d['binary.version'] = c.version
      d['binary.isolationDigest'] = c.isolationDigest
      d['target.snapshotDigest'] = c.sourceDigest
      d['target.parametersDigest'] = c.graphDigest
      d['check.projectionDigest'] = c.projectionDigest
      d['evidence.demonstrations'] = c.training + c.heldOut
      d['evidence.examplesDigest'] = c.examplesDigest
      d['evidence.candidates'] = c.candidates
      break
    case 'jsdoc':
      d['binary.version'] = c.version
      d['binary.bridgeDigest'] = c.engineDigest
      d['binary.operation'] = c.method
      d['target.snapshotDigest'] = c.sourceDigest
      d['target.parametersDigest'] = digest(c.types)
      d['check.result'] = c.result
      d['evidence.examplesDigest'] = c.group
      d['check.witnessDigest'] = c.checksDigest
      d['evidence.demonstrations'] = c.training + c.heldOut
      break
    case 'python':
      d['binary.programDigest'] = c.programDigest
      d['binary.version'] = c.version
      d['binary.bridgeDigest'] = c.bridgeDigest
      d['binary.operation'] = c.method
      d['target.snapshotDigest'] = c.sourceDigest
      d['target.parametersDigest'] = digest(c.parameters)
      d['target.signaturesDigest'] = c.signaturesDigest
      d['check.projectionDigest'] = digest(c.fields)
      d['check.schemaDigest'] = c.schemaDigest
      d['evidence.examplesDigest'] = c.examplesDigest
      d['evidence.candidates'] = c.candidates
      d['evidence.demonstrations'] = c.training + c.heldOut
      break
    case 'raster':
      d['target.snapshotDigest'] = c.sourceDigest
      d['target.readerDigest'] = digest(c.engines.map((e) => e.reader))
      d['binary.programDigest'] = digest(c.engines.map((e) => [e.version, e.programDigest]))
      d['check.witnessDigest'] = digest(c.engines.map((e) => e.witnessDigest))
      d['check.projectionDigest'] = digest(c.fields)
      d['evidence.examplesDigest'] = c.examplesDigest
      d['evidence.demonstrations'] = c.training + c.heldOut
      d['evidence.images'] = c.members.length
      break
    case 'wasm':
      d['binary.programDigest'] = c.sourceDigest
      d['binary.operation'] = c.exportName
      d['target.parametersDigest'] = digest(c.parameters)
      d['check.witnessDigest'] = c.witnessDigest
      d['evidence.candidates'] = c.candidates
      d['evidence.demonstrations'] = c.training + c.heldOut
      break
    case 'dataset':
      d['target.snapshotDigest'] = c.sourceDigest
      d['target.format'] = c.format
      d['target.keyColumn'] = c.keyColumn
      d['check.selectionDigest'] = digest(c.selected)
      d['evidence.rows'] = c.rows
      d['evidence.columns'] = c.columns
      d['evidence.automatic'] = c.automatic
      if (c.projection) {
        d['check.projectionDigest'] = digest(c.projection)
        d['evidence.demonstrations'] = c.projection.training + c.projection.heldOut
      }
      break
    case 'native':
      d['binary.programDigest'] = c.sourceDigest
      d['binary.bridgeDigest'] = c.bridgeDigest
      d['desktop.layoutDigest'] = c.layoutDigest
      d['desktop.routeDigest'] = digest(c.route)
      d['evidence.candidates'] = c.candidates
      d['evidence.demonstrations'] = c.training + c.heldOut
      break
    case 'vim':
    case 'editor':
      d['binary.programDigest'] = c.programDigest
      d['binary.bridgeDigest'] = c.bridgeDigest
      d['binary.version'] = c.version
      d['binary.operation'] = c.command
      if (c.chain) {
        d['binary.secondOperation'] = c.chain.second
        d['check.witnessDigest'] = c.chain.witnessDigest
      }
      d['binary.commandsDigest'] = digest(c.available)
      d['evidence.candidates'] = c.candidates
      d['evidence.demonstrations'] = c.training + c.heldOut
      break
    case 'wizard':
      d['ui.documentDigest'] = c.documentDigest
      d['ui.layoutDigest'] = digest([...c.steps.map((s) => s.digest), c.terminal.digest])
      d['ui.routeDigest'] = digest([
        c.steps.map(({ fields, button }) => [fields, button]),
        c.terminal.output,
      ])
      d['evidence.candidates'] = c.candidates
      d['evidence.demonstrations'] = c.training + c.heldOut
      break
    case 'widget':
      d['ui.documentDigest'] = c.documentDigest
      d['ui.layoutDigest'] = c.layoutDigest
      d['ui.routeDigest'] = digest(c.route)
      d['evidence.candidates'] = c.candidates
      d['evidence.demonstrations'] = c.training + c.heldOut
      break
    case 'rpc':
      d['target.method'] = 'POST'
      d['target.operation'] = c.operation
      d['target.parameterMode'] = c.paramStructure
      d['check.result'] = c.result
      d['evidence.specDigest'] = c.source.documentDigest
      break
    case 'graphql':
      d['target.method'] = 'POST'
      d['target.queryDigest'] = c.source.queryDigest
      d['target.parametersDigest'] = digest(c.parameters)
      d['check.projectionDigest'] = digest(c.projection)
      d['evidence.specDigest'] = c.source.documentDigest
      break
    case 'spec':
      if (c.lookup) d['check.lookupDigest'] = digest(c.lookup)
      if (c.examples) {
        d['check.bindingDigest'] = digest(c.examples.bindings)
        d['evidence.demonstrations'] = c.examples.training + c.examples.heldOut
      }
      d['target.method'] = 'GET'
      d['target.routeDigest'] = digest(c.route)
      d['target.parametersDigest'] = digest(c.parameters)
      d['check.projectionDigest'] = digest(c.projection)
      d['evidence.specDigest'] = digest(c.source)
      break
    case 'json':
      d['target.method'] = 'GET'
      d['target.parametersDigest'] = digest(c.query)
      d['check.projectionDigest'] = digest([c.collection, c.columns])
      d['check.paginationDigest'] = digest(c.pagination ?? null)
      d['evidence.demonstrations'] = c.training + c.heldOut
      break
    case 'openapi':
      d['target.method'] = 'GET'
      if ('rea' in c && c.rea) d['evidence.reaDigest'] = digest(c.rea)
  }
  return d
}

function summaryOf(tool?: Capability) {
  if (!tool) return null
  return {
    provider: tool.contract.provider,
    origin: tool.origin,
    effect: effect(tool),
    evidenceSource: tool.evidence.source,
    fingerprint: tool.evidence.fingerprint,
  }
}

function compareOne(name: string, previous?: Capability, next?: Capability) {
  const old = details(previous),
    fresh = details(next)
  const changes = [...new Set([...Object.keys(old), ...Object.keys(fresh)])]
    .sort()
    .filter((key) => old[key] !== fresh[key])
    .map((field) => ({ field, before: old[field] ?? null, after: fresh[field] ?? null }))
  const status = !previous ? 'added' : !next ? 'removed' : changes.length ? 'changed' : 'unchanged'
  const risks: string[] = []
  if (!previous) risks.push('NEW_TOOL_REVIEW_SCOPE')
  if (!next) risks.push('REMOVED_TOOL')
  if (previous && next) {
    if (effect(previous) !== effect(next)) risks.push('EFFECT_CHANGED')
    if (!compatible(previous, next, 'inputs')) risks.push('INPUT_NOT_BACKWARD_COMPATIBLE')
    if (!compatible(previous, next, 'outputs')) risks.push('OUTPUT_NOT_BACKWARD_COMPATIBLE')
    const has = (prefix: string) => changes.some((c) => c.field.startsWith(prefix + '.'))
    if (has('target')) risks.push('TARGET_CHANGED')
    if (has('binary')) risks.push('BINARY_OR_RECIPE_CHANGED')
    if (has('desktop')) risks.push('DESKTOP_INTERFACE_CHANGED')
    if (has('ui')) risks.push('UI_CHANGED')
    if (has('check')) risks.push('RESULT_CHECK_CHANGED')
    if (previous.contract.provider === 'flow' && next.contract.provider === 'flow') {
      if (previous.contract.result.reload && !next.contract.result.reload)
        risks.push('RELOAD_CHECK_REMOVED')
      if (previous.contract.demonstrations > next.contract.demonstrations)
        risks.push('FEWER_DEMONSTRATIONS')
    }
    if (changes.some((c) => c.field === 'evidence.specDigest')) risks.push('SPEC_SOURCE_CHANGED')
    if (changes.some((c) => c.field === 'evidence.reaDigest')) risks.push('REA_REFERENCE_CHANGED')
    if (changes.some((c) => c.field === 'evidence.helpDigest')) risks.push('HELP_SOURCE_CHANGED')
    if (changes.some((c) => c.field === 'evidence.limitationsDigest'))
      risks.push('LIMITATIONS_CHANGED')
  }
  if (status !== 'unchanged' && next && effect(next) === 'write')
    risks.push('WRITE_REVIEW_REQUIRED')
  const breaking = risks.some(
    (r) =>
      r.endsWith('NOT_BACKWARD_COMPATIBLE') ||
      ['REMOVED_TOOL', 'TARGET_CHANGED', 'EFFECT_CHANGED'].includes(r),
  )
  const compatibility =
    status === 'unchanged'
      ? 'unchanged'
      : breaking
        ? 'breaking'
        : risks.length
          ? 'review'
          : 'schema-compatible'
  return {
    name,
    status,
    compatibility,
    risks,
    changes,
    current: summaryOf(previous),
    candidate: summaryOf(next),
  } as const
}

export function reviewCatalogs(old: Capability[], fresh: Capability[]) {
  const before = new Map(old.map((t) => [t.name, t]))
  const after = new Map(fresh.map((t) => [t.name, t]))
  const tools = [...new Set([...before.keys(), ...after.keys()])]
    .sort()
    .map((name) => compareOne(name, before.get(name), after.get(name)))
  const summary = { added: 0, removed: 0, changed: 0, unchanged: 0 }
  for (const tool of tools) summary[tool.status]++
  const current = summarize(old)
  const candidate = summarize(fresh)
  const review = digest({ protocol: 'any2mcp-review-v1', current, candidate })
  return { review, current, candidate, summary, tools }
}
