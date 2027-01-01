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

export async function simulateDesktopGoals(t, scenario) {
  const requests = []
  const server = createServer(async (req, res) => {
    const message = await json(req)
    const data = JSON.parse(message.messages.at(-1).content)
    requests.push(data)
    const i = scenario.goals.indexOf(data.goal)
    const id = (items, label) => items?.find((c) => c.label === label)?.id
    const labels = scenario.expected[i]
    let choice
    if (data.menus) {
      const route =
        scenario.kind === 'keypad'
          ? data.keypad.find((c) => c.label.startsWith(i ? 'Add' : 'Multiply'))?.id
          : scenario.kind === 'form'
            ? 'form'
            : id(data.menus, 'Edit')
      choice = { route }
    } else if (data.inputs) {
      choice = {
        fit: 'supported',
        input1: id(data.inputs, labels[0]),
        input2: id(data.inputs, labels[1]),
        input3: id(data.inputs, labels[2]),
        output: id(data.outputs, scenario.result),
        button: 'none',
      }
    } else {
      choice = {
        field: id(data.fields, labels[0]),
        helper: id(data.commands, labels[1]),
        command: id(data.commands, labels[2]),
      }
    }
    res.end(
      JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(choice) } }],
      }),
    )
  })
  const close = () => {
    if (server.listening) server.close()
  }
  t.after(close)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { endpoint: 'http://127.0.0.1:' + server.address().port, requests, close }
}
