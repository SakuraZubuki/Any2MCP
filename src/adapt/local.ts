import { extname } from 'node:path'
import { learned } from '../capability.js'
import { parseExamples } from '../dataset/examples.js'
import { snapshot, decode } from '../dataset/reader.js'
import { learnDatasetExamples } from '../dataset/index.js'
import { inspectSheet, learnSheet } from '../sheet/index.js'
import { examples as sheetExamples } from '../sheet/infer.js'
import { inspectPython, isPythonLibrary } from '../python/engine.js'
import { preparePython } from '../python/index.js'
import { snapshot as binary } from '../wasm/host.js'
import { learnWasm, wasmInteger } from '../wasm/index.js'
import { javascript } from './javascript.js'
import type { Target, Slot } from './lesson.js'

export async function local(t: Target, s: Slot) {
  const { address, name, candidates } = t
  const { examples } = s
  const library = isPythonLibrary(address)
  switch (library ? '.py' : extname(address)) {
    case '.js':
    case '.cjs':
      return javascript(t, s)
    case '.py': {
      const source = await inspectPython(address)
      const { sourceDigest, version, programDigest, bridgeDigest, methods } = source
      const plan = candidates.length ? preparePython(source, name, examples, candidates) : undefined
      return {
        summary: {
          provider: 'python' as const,
          ...(library ? { library: address } : {}),
          sourceDigest,
          version,
          programDigest,
          bridgeDigest,
          methods,
          plans: plan?.candidates ?? 0,
        },
        async teach() {
          if (!plan) throw new Error('ADAPT_CANDIDATE')
          return learned(await plan())
        },
      }
    }
    case '.wasm': {
      const { functions, sourceDigest } = await binary(address)
      const arity = Object.keys(examples[0]!.input).length
      if (
        !functions.some((f) => f.arity === arity) ||
        Object.keys(examples[0]!.output).length !== 1 ||
        examples.some((e) =>
          [...Object.values(e.input), ...Object.values(e.output)].some(
            (v) => !wasmInteger.safeParse(v).success,
          ),
        )
      )
        throw new Error('ADAPT_WASM_SHAPE')
      const rows = examples.map(({ input, output }) => ({
        input,
        expected: Object.values(output)[0]!,
      }))
      return {
        summary: { provider: 'wasm' as const, sourceDigest, functions },
        async teach() {
          const { contract } = await learnWasm(
            address,
            name,
            { training: rows.slice(0, -1), heldOut: rows.slice(-1) },
            sourceDigest,
          )
          return learned({ name, origin: 'file:wasm', path: '/' + name, contract })
        },
      }
    }
  }
  const {
    bytes,
    source: { sourceDigest, format },
  } = await snapshot(address)
  // The two XLSX readers accept disjoint cell structures. Decide on the
  // bytes alone, before any example matching. Never retry a failed lesson.
  let data
  try {
    data = await decode(bytes, format)
  } catch (error) {
    if (format !== 'xlsx') throw error
    const sheet = await inspectSheet(address).catch(() => {
      throw error
    })
    if (sheet.sourceDigest !== sourceDigest) throw new Error('ADAPT_CHANGED')
    sheetExamples(examples)
    return {
      summary: {
        provider: 'sheet' as const,
        sourceDigest,
        format,
        graphDigest: sheet.graphDigest,
        rows: sheet.rows,
        columns: sheet.columns.length,
        formulas: sheet.columns.filter((c) => c.kind === 'formula').length,
      },
      async teach() {
        return learned((await learnSheet(address, sourceDigest, name, examples)).declaration)
      },
    }
  }
  if (Object.keys(examples[0]!.input).length !== 1) throw new Error('ADAPT_DATASET_KEY')
  const rows = examples.map(({ input, output }) => ({
    input: { key: Object.values(input)[0]! },
    output,
  }))
  parseExamples(rows)
  return {
    summary: {
      provider: 'dataset' as const,
      sourceDigest,
      format,
      rows: data.rows.length,
      columns: data.headers.length,
    },
    async teach() {
      const { contract } = await learnDatasetExamples(address, name, rows)
      if (contract.sourceDigest !== sourceDigest || contract.format !== format)
        throw new Error('ADAPT_CHANGED')
      return learned({ name, origin: 'file:dataset', path: '/' + name, contract })
    },
  }
}
