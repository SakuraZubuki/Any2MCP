import { VERSION } from '../version.js'
import type { Candidate } from './desktop.js'
import { effectSamples } from './desktop-effect-samples.js'
import { inferFields } from './desktop-field-groups.js'
import {
  passiveGroups,
  probeFields,
  type FieldEvidence,
  type PassiveGroup,
} from './desktop-field-probes.js'
import { ensureDesktop as check } from './desktop-host.js'
import { suggestionFor, type Inventory } from './desktop-suggestions.js'
import type { TaskBinding } from './desktop-task.js'
import { hash, type WindowSuggestions } from './local.js'

type Field = Pick<Candidate, 'name' | 'title'>
type FieldProposal = {
  approval: string
  inputs: (Field & { samples: string[] })[]
  outputs: Field[]
  passive?: PassiveGroup[]
}
export type FieldPreview = {
  fieldProposal: FieldProposal | null
  fieldEvidence?: FieldEvidence
  suggestions?: WindowSuggestions | null
}

// Keep the probe grant separate from permission to calibrate or publish a tool.
export function proposeFields(
  b: Pick<TaskBinding, 'start' | 'locate'>,
  window: string,
  pool: Inventory,
): FieldProposal | null {
  const passive = passiveGroups(b.start)
  if (
    !pool.inputs.length ||
    pool.inputs.length > 8 ||
    pool.outputs.length < 2 ||
    pool.outputs.length + passive.reduce((n, group) => n + group.count, 0) > 16 ||
    !pool.inputs.every((c) => pool.outputs.includes(c))
  )
    return null
  const inputs = pool.inputs.map(({ name, title }, i) => ({
    name,
    title,
    samples: effectSamples(b.locate(b.start, i)!),
  }))
  const outputs = pool.outputs.map(({ name, title }) => ({ name, title }))
  const approval = hash(
    JSON.stringify([
      VERSION,
      'discover-fields',
      window,
      inputs,
      outputs,
      ...(passive.length ? [passive] : []),
    ]),
  )
  return { approval, inputs, outputs, ...(passive.length ? { passive } : {}) }
}

export async function discoverFields(
  b: TaskBinding,
  window: string,
  candidates: Candidate[],
  pool: Inventory,
  grant?: string,
): Promise<FieldPreview> {
  const fieldProposal = proposeFields(b, window, pool)
  if (grant === undefined) return { fieldProposal }
  check(fieldProposal && grant === fieldProposal.approval, 'FIELDS_APPROVAL')
  const { inputs, outputs, passive } = fieldProposal
  const fieldEvidence = await probeFields(b, inputs, outputs, passive)
  const groups = inferFields(
    b.actions,
    outputs.map((f) => f.name),
    fieldEvidence.trials,
  )
  const suggestions = suggestionFor(
    window,
    candidates,
    pool,
    [],
    groups.map(({ tools, result }) => ({
      kind: 'form',
      inputs: tools.map((t) => pool.inputs.find((c) => c.name === t)!),
      output: pool.outputs.find((c) => c.name === result)!,
    })),
  )
  return { fieldProposal, fieldEvidence, suggestions }
}
