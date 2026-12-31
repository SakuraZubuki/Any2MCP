import { createServer } from 'node:http'
import { once } from 'node:events'
import { JSONRPCServer } from 'json-rpc-2.0'

export const method = 'formatPlaque'
export const converter = 'icu_latin_ascii'
export const task = 'exhibit_sign'

// Answers for an older display, independently specified without intermediate values.
const example = (piece, sign) => ({ input: { piece }, output: { sign } })
export const examples = [
  example('M-32', 'Musee H-2 / Ete bleu'),
  example('M-14', 'Musee H-7 / Jardin rojo'),
  example('M-55', 'Musee H-3 / Citta nuova'),
  example('M-21', 'Musee H-1 / Ile verte'),
  example('M-73', 'Musee H-9 / Foret noire'),
]
export const checks = [
  example('M-97', 'Musee H-5 / Cafe du port'),
  example('M-62', 'Musee H-4 / Coracao'),
]
export const rules = [
  { from: 'input.piece', to: 2, argument: 'key' },
  { from: 2, field: 2, to: 1, argument: 'title' },
  { from: 2, field: 3, to: 1, argument: 'hall' },
  { from: 1, field: 'caption', to: 3, argument: 'text' },
  { from: 3, field: 'text', to: 'output.sign' },
  // Two permitted alternatives. Examples decide whether the display needs
  // the hall and prefix, and whether to strip accents after formatting.
  { from: 2, field: 2, to: 3, argument: 'text' },
  { from: 1, field: 'caption', to: 'output.sign' },
]

export function request(snapshot) {
  return {
    version: 1,
    name: task,
    topology: 'graph',
    maxSteps: 3,
    maxCalls: 256,
    sources: [
      { kind: 'catalog', name: method },
      { kind: 'dataset', snapshot },
      { kind: 'catalog', name: converter },
    ],
    examples,
  }
}

// A deterministic formatter. Both slots accept the same type and length,
// so misplaced values can never be hidden by a narrower server-side schema.
export async function openMuseum() {
  const rpc = new JSONRPCServer({ errorListener: () => {} })
  rpc.addMethod(method, ({ title, hall }) => 'Musée ' + hall + ' / ' + title)
  const calls = []
  let phase = 'setup'
  let invalid = 0
  const server = createServer(async (req, res) => {
    try {
      if (
        req.method !== 'POST' ||
        req.url !== '/rpc' ||
        req.headers['content-type'] !== 'application/json' ||
        req.headers.cookie ||
        req.headers.authorization
      )
        throw new Error()
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        if ((size += chunk.length) > 8192) throw new Error()
        chunks.push(chunk)
      }
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (
        input?.jsonrpc !== '2.0' ||
        input.method !== method ||
        typeof input.id !== 'string' ||
        Object.keys(input).length !== 4 ||
        typeof input.params?.title !== 'string' ||
        typeof input.params?.hall !== 'string' ||
        Object.keys(input.params).length !== 2
      )
        throw new Error()
      calls.push({ phase, method: input.method, params: input.params })
      const result = await rpc.receive(input)
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result))
    } catch {
      invalid++
      res.writeHead(400).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin,
    url: origin + '/rpc',
    calls,
    phase(name) {
      phase = name
    },
    get invalid() {
      return invalid
    },
    close: () =>
      new Promise((done) => {
        server.close(done)
        server.closeAllConnections()
      }),
  }
}
