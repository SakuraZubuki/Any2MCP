import { parentPort, workerData } from 'node:worker_threads'
import { createContext, Script } from 'node:vm'
import type { Invocation } from './engine.js'

// Execute only the already reviewed CommonJS file. No host objects, imports,
// timers, process, or environment are supplied to the library. This is a
// reproducibility boundary for trusted calculations, not an OS sandbox.
const { source, calls } = workerData as { source: string; calls: Invocation[] }
const bootstrap = new Script('var self=globalThis, module={exports:{}}, exports=module.exports')
const program = new Script(source, { filename: 'reviewed.cjs' })
const results = []
for (const { method, args } of calls) {
  const ctx = createContext(Object.create(null), {
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: 'afterEvaluate',
  })
  bootstrap.runInContext(ctx)
  program.runInContext(ctx, { timeout: 500 })
  const target = Object.getOwnPropertyDescriptor(ctx.module.exports, method)
  if (!target || typeof target.value !== 'function') throw new Error('JSDOC_EXPORT')
  // Inputs are host primitives only. Neither documentation snippets nor user
  // strings are concatenated into the program.
  const result = Reflect.apply(target.value, undefined, args)
  if (
    !['string', 'boolean', 'number'].includes(typeof result) ||
    (typeof result === 'string' && result.length > 1024)
  )
    throw new Error('JSDOC_RESULT')
  results.push(result)
}
parentPort!.postMessage(results)
