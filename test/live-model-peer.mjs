import { once } from 'node:events'
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'
import { runAgent } from '../dist/live/agent.js'

// Both the model and MCP peer are synthetic. Responses can deliberately
// violate the dynamic grammar to test local enforcement before dispatch.
export async function simulate(t, outputs, decisions, tools) {
  const calls = [],
    requests = [],
    events = []
  const peer = {
    listTools: async () => ({ tools }),
    callTool: async ({ name, arguments: input }) => {
      const structuredContent = outputs[calls.length]
      calls.push({ tool: name, input })
      return { structuredContent, content: [] }
    },
  }
  const endpoint = createServer(async (req, res) => {
    const content = JSON.stringify(decisions[requests.length] ?? { answer: 'Finished.' })
    requests.push(await json(req))
    res
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }))
  })
  endpoint.listen(0, '127.0.0.1')
  await once(endpoint, 'listening')
  t.after(() => {
    endpoint.close()
    endpoint.closeAllConnections()
  })
  const run = (goal, maxSteps = 6) =>
    runAgent(peer, {
      goal,
      maxSteps,
      model: 'test',
      endpoint: 'http://127.0.0.1:' + endpoint.address().port,
      observeLivePages: true,
      onEvent: (event) => events.push(event),
    })
  const names = (round) =>
    requests[round].response_format.json_schema.schema.anyOf.flatMap(
      (item) => item.properties.tool?.enum ?? [],
    )
  const last = (round) => requests[round].messages.at(-1).content
  return { run, calls, requests, events, names, last, peer, port: endpoint.address().port }
}
