import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { join } from 'node:path'
import type { z } from 'zod'
import type { Policy } from '../catalog.js'
import { runtimeFor } from '../server.js'
import { verifySuite } from '../verification/index.js'
import { VERSION } from '../version.js'
import type { workflowDefinition } from '../workflows/index.js'
import { projectSuite, type Project } from './project.js'

export type Graph = z.infer<typeof workflowDefinition>
type Trace = { completed: string[]; active?: string }

// A mismatched public result implicates a chain, not necessarily its final operation.
export function lineage(graph: Graph, fields: string[]) {
  const ids = new Set<string>()
  function add(ref: string) {
    const id = ref.split('.')[0]!
    if (id === 'input' || ids.has(id)) return
    ids.add(id)
    const node = graph.steps.find((s) => s.id === id)!
    for (const arg of Object.values(node.args)) if (typeof arg === 'string') add(arg)
  }
  for (const field of fields) add(graph.outputs[field]!)
  return graph.steps.filter((s) => ids.has(s.id)).map((s) => s.id)
}

export async function audit(
  project: Project,
  graph: Graph,
  team: boolean,
  root: string,
  policy: Policy,
) {
  const file = join(root, project.name + '.json')
  const traces: Trace[] = project.examples.map(() => ({ completed: [] }))
  let trace: Trace | undefined
  // Keep traces local. Public MCP failures remain redacted even in team mode.
  const runtime = await runtimeFor(
    join(root, 'tools'),
    { ...policy, ...(team ? { team: file } : { workflow: [file] }) },
    (id, event) => {
      if (!trace) return
      if (event === 'started') trace.active = id
      else {
        trace.completed.push(id)
        delete trace.active
      }
    },
  )
  const client = new Client({ name: 'any2mcp-audit', version: VERSION })
  try {
    const [outside, inside] = InMemoryTransport.createLinkedPair()
    await runtime.server.connect(inside)
    await client.connect(outside)
    const report = await verifySuite(client, projectSuite(project), (index) => {
      trace = traces[index - 1]
    })
    const cases = report.cases.map((row) => {
      const { completed, active } = traces[row.index - 1]!
      return {
        ...row,
        completed,
        ...(active ? { interruptedAt: active } : {}),
        ...(row.status === 'mismatch' ? { contributors: lineage(graph, row.fields) } : {}),
      }
    })
    const interrupted = [
      ...new Set(cases.flatMap((c) => (c.interruptedAt ? [c.interruptedAt] : []))),
    ]
    return { ...report, cases, interrupted }
  } finally {
    await client
      .close()
      .finally(() => runtime.server.close())
      .finally(runtime.stop)
  }
}
