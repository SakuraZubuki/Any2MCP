import type { FieldTrial } from './desktop-field-probes.js'

type Group = { tools: string[]; result: string }

// Never trim a four-field explanation to fit the form calibrator. With at
// most eight writable fields, even a full scan costs at most 255 subsets.
function largest(fields: string[], conflicts: Map<string, Set<string>>) {
  const groups: string[][] = []
  let width = 0
  for (let mask = 1; mask < 1 << fields.length; mask++) {
    const tools = fields.filter((_, index) => mask & (1 << index))
    if (tools.length < width || tools.some((a) => tools.some((b) => conflicts.get(a)!.has(b))))
      continue
    if (tools.length > 3) return []
    if (tools.length > width) groups.length = 0
    width = tools.length
    groups.push(tools)
  }
  return groups
}

// The probe already checked complete observations and repeated each pass.
// Field names are opaque identities, used for stable ordering only.
export function inferFields(inputs: string[], outputs: string[], trials: FieldTrial[]): Group[] {
  const readable = new Set(outputs)
  if (
    !inputs.length ||
    inputs.length > 8 ||
    outputs.length > 16 ||
    trials.length !== 3 * inputs.length ||
    new Set(inputs).size !== inputs.length ||
    readable.size !== outputs.length ||
    !inputs.every((name) => readable.has(name))
  )
    return []
  const fields = [...inputs].sort()
  const evidence = new Map(fields.map((name) => [name, [] as FieldTrial[]]))
  const conflicts = new Map(fields.map((name) => [name, new Set<string>()]))
  for (const trial of trials) {
    const { tool, changed, echoes } = trial
    const rows = evidence.get(tool)
    if (
      !rows ||
      rows.length >= 3 ||
      changed.length > outputs.length ||
      new Set(changed).size !== changed.length ||
      echoes.length > changed.length ||
      echoes.some((name) => !changed.includes(name))
    )
      return []
    rows.push(trial)
    for (const other of changed) {
      if (other === tool || !readable.has(other)) return []
      // One overwrite in either direction is enough to disallow joint use.
      if (evidence.has(other)) {
        conflicts.get(tool)!.add(other)
        conflicts.get(other)!.add(tool)
      }
    }
  }
  const primary: Group[] = []
  const fallback: Group[] = []
  for (const result of [...outputs].sort()) {
    const writers = new Set<string>()
    const supported = new Set<string>()
    for (const [tool, rows] of evidence) {
      const effects = rows.filter((t) => t.changed.includes(result))
      if (effects.length) writers.add(tool)
      if (
        new Set(effects.map((t) => t.input)).size >= 2 &&
        effects.some((t) => !t.echoes.includes(result))
      )
        supported.add(tool)
    }
    if (!supported.size) continue

    // A writable result can itself replace part of a second representation.
    // Account for the whole coupled component before accepting any subset.
    // A single observed change or a pure echo can block an incomplete group
    // but is never sufficient to publish an input.
    const writable = evidence.has(result)
    if (writable) {
      writers.add(result)
      for (const tool of writers) for (const peer of conflicts.get(tool)!) writers.add(peer)
      writers.delete(result)
    }
    for (const tools of largest([...writers].sort(), conflicts)) {
      if (tools.every((tool) => supported.has(tool)))
        (writable ? fallback : primary).push({ tools, result })
    }
  }
  return (primary.length ? primary : fallback).slice(0, 4)
}
