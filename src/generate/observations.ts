import type { Capability } from '../capability.js'
import type { Project } from './project.js'

// Emit only learned structure, never any row, training value or user program path.
// A source is linked by tool name to the selected fingerprint and graph arguments.
export function observations(project: Project, selected: Capability[]) {
  const results = []
  for (const source of project.sources) {
    const t = selected.find((t) => t.name === source.name)
    if (!t || source.kind === 'catalog') continue
    const c = t.contract
    const label = { name: t.name, provider: c.provider }
    switch (c.provider) {
      case 'dataset':
        if (c.projection)
          results.push({
            ...label,
            training: c.projection.training,
            heldOut: c.projection.heldOut,
            keyColumn: c.keyColumn,
            fields: c.outputs.map((o, i) => ({ alias: o.name, column: c.selected[i] })),
          })
        break
      case 'table':
        if (c.projection)
          results.push({
            ...label,
            training: c.projection.training,
            heldOut: c.projection.heldOut,
            keyColumn: c.projection.positions[0]! + 1,
            fields: c.outputs.map((o, i) => ({
              alias: o.name,
              column: c.projection!.positions[i + 1]! + 1,
            })),
          })
        break
      case 'spec':
        if (c.examples)
          results.push({
            ...label,
            training: c.examples.training,
            heldOut: c.examples.heldOut,
            operation: c.operation,
            candidates: c.examples.candidates.length,
            key: c.lookup!.key,
            fields: c.examples.bindings,
          })
        break
      case 'vim':
      case 'editor':
        results.push({
          ...label,
          training: c.training,
          heldOut: c.heldOut,
          candidates: c.candidates,
          actions: c.chain ? [c.command, c.chain.second] : [c.command],
        })
        break
      case 'filter':
        results.push({
          ...label,
          training: c.training,
          heldOut: c.heldOut,
          candidates: c.candidates,
          options: c.selected.map((s) => s.flag),
        })
        break
    }
  }
  return results.length ? { observations: results } : {}
}
