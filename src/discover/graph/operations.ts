import type { PoolTool } from '../catalog.js'
import type { Edge } from '../request.js'
import type { Row } from './request.js'

export type Operation = {
  index: number
  inputs: string[]
  outputs: string[]
  lookup?: Edge[]
  tool?: PoolTool
  accepts: (args: Row) => boolean
  read: (args: Row) => Promise<Row | undefined>
}

// A physical read may expose multiple columns. Search over a single read
// per key and wire instead of charging once per projected field. Only the
// columns used in the winning graph are learned and granted at deployment.
export function operations(edges: Edge[], tools: PoolTool[]) {
  const groups = new Map<string, Edge[]>()
  for (const e of edges) {
    const k = JSON.stringify([e.group, e.position.key])
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k)!.push(e)
  }
  const ops: Operation[] = []
  for (const lookup of groups.values()) {
    const outputs = lookup.map((_, i) => 'field_' + (i + 1))
    ops.push({
      index: ops.length,
      inputs: ['key'],
      outputs,
      lookup,
      accepts: (args) => !!args.key && args.key.length <= 256,
      async read(args) {
        const row: Row = {}
        for (const [i, e] of lookup.entries()) {
          const value = await e.read(args.key!)
          if (value === undefined) return
          row[outputs[i]!] = value
        }
        return row
      },
    })
  }
  for (const tool of tools)
    ops.push({
      index: ops.length,
      tool,
      inputs: tool.inputs,
      outputs: tool.outputs,
      accepts: (args) => tool.accepts(args),
      read: (args) => tool.run(args),
    })
  return ops
}
