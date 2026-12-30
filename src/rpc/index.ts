import { parseJson } from '../strict-json.js'
import { randomUUID } from 'node:crypto'
import { rpcContract, accepts, type RpcContract, type IO } from './binding.js'

export { rpcContract, isRpcIdentity, type RpcContract } from './binding.js'
export { importRpc } from './compile.js'

export function describeRpc(contract: RpcContract) {
  const c = rpcContract.parse(contract)
  return (
    'Call the approved read-only JSON-RPC method ' +
    c.operation +
    ' with fixed ' +
    c.paramStructure +
    ' parameters. Use plain labels or codes. The server owner must verify read-only behavior.'
  )
}

function object(raw: unknown, keys: string[]) {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).length !== keys.length ||
    !keys.every((k) => Object.hasOwn(raw, k))
  )
    throw new Error('RPC_INVALID_OBJECT')
  return raw as Record<string, unknown>
}
function check(raw: unknown, fields: IO[], input: boolean) {
  const data = object(
    raw,
    fields.map((f) => f.name),
  )
  const result: Record<string, string> = {}
  for (const f of fields) {
    const value = data[f.name]
    if (!accepts(f, value, input)) throw new Error('RPC_INVALID_VALUE')
    result[f.name] = value
  }
  return result
}
function params(c: RpcContract, args: Record<string, string>) {
  try {
    const values = check(args, c.inputs, true)
    return c.paramStructure === 'by-name' ? values : c.inputs.map((f) => values[f.name]!)
  } catch {
    throw new Error('RPC_INVALID_INPUT')
  }
}

const invalid = () => new Error('RPC_INVALID_RESPONSE')
export async function runRpc(
  url: string,
  contract: RpcContract,
  args: Record<string, string>,
): Promise<Record<string, string>> {
  const parsed = rpcContract.safeParse(contract)
  if (!parsed.success || parsed.data.endpoint !== url) throw new Error('RPC_INVALID_BINDING')
  const c = parsed.data
  const id = randomUUID()
  const body = JSON.stringify({ jsonrpc: '2.0', id, method: c.operation, params: params(c, args) })
  try {
    const response = await fetch(c.endpoint, {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body,
    })
    if (
      response.status !== 200 ||
      !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i.test(
        response.headers.get('content-type') ?? '',
      ) ||
      !response.body
    ) {
      await response.body?.cancel()
      throw invalid()
    }
    const chunks: Uint8Array[] = []
    let bytes = 0
    for await (const chunk of response.body) {
      bytes += chunk.byteLength
      if (bytes > 128 * 1024) throw invalid()
      chunks.push(chunk)
    }
    const envelope = object(parseJson(Buffer.concat(chunks)), ['jsonrpc', 'id', 'result'])
    if (envelope.jsonrpc !== '2.0' || envelope.id !== id) throw invalid()
    const result =
      c.result === 'string' ? { [c.outputs[0]!.name]: envelope.result } : envelope.result
    return check(result, c.outputs, false)
  } catch {
    throw invalid()
  }
}
