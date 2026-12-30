import { compile, snapshot } from '../readback/contract.js'
import { executeReadback } from '../readback/index.js'
import { runWorkflow, type WorkflowPeer } from '../workflows/index.js'
import type { Team } from './contract.js'

// Keep the reviewed graph and all upstream validation. Only the writer's public
// result changes: an observed record need not have any write receipt to return.
export async function guardWrite(team: Team, peer: WorkflowPeer) {
  if (!team.readback) return
  const last = team.workflow.steps.at(-1)!
  const plan = await compile(peer, await snapshot(peer), team.name, {
    version: 1,
    action: last.tool,
    ...team.readback,
  })
  if (!plan.journal) throw new Error('TEAM_READBACK_REQUIRES_JOURNAL')
  const workflow = {
    ...team.workflow,
    outputs: {
      status: last.id + '.status',
      confirmation: last.id + '.confirmation',
    },
  }
  const listTools: WorkflowPeer['listTools'] = async () => {
    const { tools } = await peer.listTools()
    return {
      tools: tools.map((tool) =>
        tool.name === last.tool ? { ...plan.tool, name: last.tool } : tool,
      ),
    }
  }
  const bind = (fields: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(fields).map(([field, arg]) => {
        const ref = last.args[arg]
        return [field, typeof ref === 'string' ? ref : { constant: true }]
      }),
    )
  const review = {
    role: team.assignments.get(plan.observer),
    observer: plan.observer,
    action: last.id,
    lookup: bind(plan.lookup),
    match: bind(plan.match),
    presence: plan.presence,
    journal: true,
  }
  async function run(input: Record<string, unknown>) {
    let reply: Awaited<ReturnType<typeof executeReadback>> | undefined
    const guarded: WorkflowPeer = {
      listTools,
      async callTool(params) {
        if (params.name !== last.tool) return peer.callTool(params)
        if (reply) throw new Error('TEAM_REPEATED_WRITE')
        reply = await executeReadback(peer, plan, params.arguments ?? {}, async (phase) => {
          // After submission the writer may have disappeared. The observer
          // still checks its own pinned inventory in peer.callTool.
          if (phase === 'after') return true
          return peer.listTools().then(
            () => true,
            () => false,
          )
        })
        return reply
      },
    }
    try {
      await runWorkflow(guarded, workflow, input)
    } catch (e) {
      // The generic workflow runner masks all terminal errors as uncertain.
      // Preserve the readback engine's own fixed, value-free diagnoses.
      if (reply && 'isError' in reply) return reply
      throw e
    }
    if (!reply) throw new Error('TEAM_FAILED')
    return reply
  }
  return { workflow, listTools, review, run }
}
