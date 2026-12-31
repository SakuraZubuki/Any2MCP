import { request, type IncomingMessage } from 'node:http'
import { parseJson } from '../strict-json.js'

export type Message = { role: 'system' | 'user' | 'assistant'; content: string }
export type ObjectValue = Record<string, unknown>
export function record(v: unknown): v is ObjectValue {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

// Accept only the literal local origin. Do not pass this address to a URL
// normalizer, proxy, DNS resolver or redirect handler.
export function localPort(origin: string) {
  const port =
    typeof origin === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/?$/.exec(origin)
  if (!port || Number(port[1]) > 65535) throw new Error('LIVE_AGENT_ENDPOINT')
  return Number(port[1])
}

export async function completion(
  port: number,
  model: string,
  messages: Message[],
  schema: ObjectValue,
) {
  const data = Buffer.from(
    JSON.stringify({
      model,
      messages,
      stream: false,
      temperature: 0,
      max_tokens: 1024,
      chat_template_kwargs: { enable_thinking: false },
      response_format: {
        type: 'json_schema',
        json_schema: { name: 'live_action', strict: true, schema },
      },
    }),
  )
  if (data.length > 256 * 1024) throw new Error('LIVE_AGENT_CONTEXT')
  const signal = AbortSignal.timeout(120000)
  try {
    const response = await new Promise<IncomingMessage>((accept, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port,
          family: 4,
          agent: false,
          signal,
          method: 'POST',
          path: '/v1/chat/completions',
          headers: { 'content-type': 'application/json', 'content-length': data.length },
        },
        accept,
      )
      req.on('error', reject)
      req.end(data)
    })
    if (response.statusCode !== 200) {
      response.destroy()
      throw new Error('LIVE_MODEL_HTTP_' + response.statusCode)
    }
    const chunks: Buffer[] = []
    let size = 0
    for await (const piece of response) {
      size += piece.length
      if (size > 128 * 1024) throw new Error('LIVE_MODEL_SIZE')
      chunks.push(piece)
    }
    const reply = parseJson(Buffer.concat(chunks))
    const choice = record(reply) && Array.isArray(reply.choices) ? reply.choices[0] : undefined
    if (!record(choice) || !record(choice.message)) throw new Error('LIVE_MODEL_RESPONSE')
    // Some templates put thinking in a separate property, while others
    // prepend a tagged block. Neither belongs in events or conversation history.
    const text = choice.message.content
    if (typeof text !== 'string' || choice.finish_reason === 'length') return undefined
    try {
      const json = text.trim().replace(/^<think>[\s\S]*?<\/think>\s*/, '')
      if (!json || /<\/?think>/i.test(json)) return undefined
      return parseJson(Buffer.from(json))
    } catch {
      return undefined
    }
  } catch (e) {
    if (signal.aborted) throw new Error('LIVE_MODEL_TIMEOUT')
    if (e instanceof Error && /^LIVE_MODEL_(?:SIZE|RESPONSE|HTTP_\d{3})$/.test(e.message)) throw e
    throw new Error('LIVE_MODEL_UNAVAILABLE')
  }
}
