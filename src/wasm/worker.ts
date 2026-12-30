import { workerData, parentPort } from 'node:worker_threads'
import type { Request } from './host.js'

const { bytes, functions, calls } = workerData as {
  bytes: Uint8Array<ArrayBuffer>
  functions: { name: string; arity: number }[]
  calls: Request[]
}
const module = new WebAssembly.Module(bytes)
const exports = WebAssembly.Module.exports(module)
if (
  WebAssembly.Module.imports(module).length !== 0 ||
  exports.length !== functions.length ||
  exports.some((item, i) => item.kind !== 'function' || item.name !== functions[i]?.name)
)
  throw new Error('WASM_UNSUPPORTED')

const results = calls.map(({ name, args }) => {
  const instance = new WebAssembly.Instance(module)
  const fn = instance.exports[name]
  if (typeof fn !== 'function' || fn.length !== args.length) throw new Error('WASM_SIGNATURE')
  try {
    return fn(...args)
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) return null
    throw error
  }
})
parentPort!.postMessage(results)
