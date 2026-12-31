import { z } from 'zod'
import { identifier } from '../primitives.js'
import { inspectPython, callPython, type Method, type Answer, type PythonSource } from './engine.js'
import {
  accepts,
  approvedMethods,
  bound,
  hash,
  hint,
  list,
  location,
  pythonContract,
  schema,
  signatures,
  supports,
  text,
  type PythonContract,
  type Projection,
  type Parameter,
  type Hint,
} from './contract.js'
export { pythonContract, isPythonIdentity, supports } from './contract.js'
export type { PythonSource, PythonContract }

const sample = z.strictObject({
  input: z.record(identifier, text),
  output: z.record(identifier, text),
})
const examples = z.array(sample).min(3).max(12)
type Row = z.infer<typeof sample>
const sameKeys = (r: Record<string, string>, keys: string[]) =>
  Object.keys(r).sort().join() === keys.join()

function cases(raw: unknown) {
  const parsed = examples.safeParse(raw)
  if (!parsed.success) throw new Error('PYTHON_EXAMPLES')
  const rows = parsed.data
  const inputs = Object.keys(rows[0]!.input).sort()
  const outputs = Object.keys(rows[0]!.output).sort()
  const training = rows.slice(0, -1)
  if (
    !inputs.length ||
    inputs.length > 3 ||
    !outputs.length ||
    outputs.length > 4 ||
    rows.some((r) => !sameKeys(r.input, inputs) || !sameKeys(r.output, outputs)) ||
    !list(rows.map((r) => JSON.stringify(inputs.map((k) => r.input[k]))))
  )
    throw new Error('PYTHON_EXAMPLES')
  if (
    inputs.some((k) => new Set(training.map((r) => r.input[k])).size < 2) ||
    outputs.some((k) => new Set(training.map((r) => r.output[k])).size < 2)
  )
    throw new Error('PYTHON_NO_VARIATION')
  const examplesDigest = hash([
    inputs,
    outputs,
    rows.map((r) => [inputs.map((k) => r.input[k]), outputs.map((k) => r.output[k])]),
  ])
  return { inputs, outputs, training, held: rows.at(-1)!, examplesDigest }
}

export function pythonExamplesDigest(raw: unknown) {
  return cases(raw).examplesDigest
}
export function pythonHints(values: string[]): Hint[] {
  const hints = values.map((s) => {
    const [alias, name, ...extra] = s.split('=')
    if (extra.length) throw new Error('PYTHON_BIND')
    return hint.parse({ alias, name })
  })
  if (!list(hints.map((h) => h.alias)) || !list(hints.map((h) => h.name)))
    throw new Error('PYTHON_BIND')
  return hints.sort((a, b) => (a.alias < b.alias ? -1 : 1))
}

type Wiring = { method: Method; parameters: Parameter[] }
function align(method: Method, inputs: string[], training: Row[], hints: Hint[]) {
  const found: Wiring[] = []
  if (method.parameters.length !== inputs.length) return found
  function choose(parameters: Parameter[], remaining: string[]) {
    const p = method.parameters[parameters.length]
    if (!p) {
      if (hints.every((h) => parameters.some((a) => a.alias === h.alias && a.name === h.name)))
        found.push({ method, parameters })
      return
    }
    for (const alias of remaining) {
      if (training.every((row) => accepts(p.type, row.input[alias]!)))
        choose(
          [...parameters, { ...p, alias }],
          remaining.filter((k) => k !== alias),
        )
    }
  }
  choose([], inputs)
  return found
}

// Search only the training rows. Keep at most two witnesses of ambiguity.
// An output key cannot fill two distinct business fields.
function project(aliases: string[], rows: Row[], results: Answer[]) {
  const first = results[0]!
  const found: Projection[][] = []
  function choose(fields: Projection[]) {
    if (found.length > 1) return
    const alias = aliases[fields.length]
    if (!alias) {
      found.push(fields)
      return
    }
    for (const { type, key } of first.fields) {
      if (
        !fields.some((f) => f.key === key) &&
        results.every((r, i) =>
          r.fields.some((f) => f.key === key && f.value === rows[i]!.output[alias]),
        )
      )
        choose([...fields, { alias, key, type }])
    }
  }
  choose([])
  return found
}

type Match = Wiring & { schemaDigest: string; result: Answer['kind']; fields: Projection[] }
function argumentsFor(params: Parameter[], input: Record<string, string>) {
  if (
    Object.keys(input).length !== params.length ||
    params.some((p) => !Object.hasOwn(input, p.alias) || !accepts(p.type, input[p.alias]!))
  )
    return
  return params.map((p) => input[p.alias]!)
}
function extract(spec: Pick<Match, 'schemaDigest' | 'fields'>, answer: Answer | null) {
  if (!answer || schema(answer) !== spec.schemaDigest) return
  const data: Record<string, string> = {}
  for (const { alias, key, type } of spec.fields) {
    const field = answer.fields.find((f) => f.key === key && f.type === type)
    if (!field || !text.safeParse(field.value).success) return
    data[alias] = field.value
  }
  return data
}

export async function previewPython(file: string) {
  const { sourceDigest, programDigest, bridgeDigest, version, methods } = await inspectPython(file)
  return { sourceDigest, programDigest, bridgeDigest, version, methods, authorization: 'none' }
}

export async function loadPythonSources(files: string[]) {
  if (files.length > 8) throw new Error('PYTHON_SCOPE')
  const modules = new Map<string, PythonSource>()
  for (const file of files) {
    const source = await inspectPython(file)
    if (modules.has(source.sourceDigest)) throw new Error('PYTHON_DUPLICATE_SOURCE')
    modules.set(source.sourceDigest, source)
  }
  return modules
}

// Plan first so a bad request later in a batch cannot cause an earlier trial.
export function preparePython(
  source: PythonSource,
  name: string,
  raw: unknown,
  requested: string[],
  bindings: string[] = [],
  previous?: PythonContract,
) {
  identifier.parse(name)
  const { training, held, examplesDigest, inputs, outputs } = cases(raw)
  if (previous && (previous.operation !== name || previous.examplesDigest !== examplesDigest))
    throw new Error('PYTHON_BASELINE')
  const hints = pythonHints(bindings)
  const reviewed = approvedMethods.parse(requested).sort()
  const methods = reviewed.map((name) => {
    const method = source.methods.find((m) => m.name === name)
    if (!method) throw new Error('PYTHON_CANDIDATE')
    return method
  })
  const options = methods.flatMap((m) => align(m, inputs, training, hints))
  if (!options.length) throw new Error(hints.length ? 'PYTHON_BIND' : 'PYTHON_NO_MATCH')
  const execute = async () => {
    const matches: Match[] = []
    let probes = 0
    for (const option of options) {
      const results: Answer[] = []
      for (const row of training) {
        probes++
        const answer = await callPython(
          source,
          option.method.name,
          argumentsFor(option.parameters, row.input)!,
        )
        if (
          !answer ||
          (results.length && schema(results[0]!) !== schema(answer)) ||
          !outputs.every((k) => answer.fields.some((f) => f.value === row.output[k]))
        )
          break
        results.push(answer)
      }
      if (results.length !== training.length) continue
      for (const fields of project(outputs, training, results)) {
        matches.push({
          ...option,
          schemaDigest: schema(results[0]!),
          result: results[0]!.kind,
          fields,
        })
        if (matches.length > 1) throw new Error('PYTHON_AMBIGUOUS')
      }
    }
    const match = matches[0]
    if (!match) throw new Error('PYTHON_NO_MATCH')
    const { method, parameters, result, schemaDigest, fields } = match
    if (
      previous &&
      (parameters.some(
        (p) => !previous.parameters.some((q) => q.alias === p.alias && q.type === p.type),
      ) ||
        fields.some((f) => !previous.fields.some((q) => q.alias === f.alias && q.type === f.type)))
    )
      throw new Error('PYTHON_BASELINE')
    for (const [row, error] of [
      [held, 'PYTHON_HOLDOUT'],
      [training[0]!, 'PYTHON_REPLAY'],
    ] as const) {
      const args = argumentsFor(parameters, row.input)
      const outcome = args && extract(match, await callPython(source, method.name, args))
      if (!outcome || outputs.some((k) => outcome[k] !== row.output[k])) throw new Error(error)
    }
    const { version, sourceDigest, programDigest, bridgeDigest } = source
    const contract = pythonContract.parse({
      provider: 'python',
      operation: name,
      source: location(source),
      sourceDigest,
      programDigest,
      bridgeDigest,
      version,
      reviewed,
      signaturesDigest: signatures(methods),
      hints,
      examplesDigest,
      method: method.name,
      line: method.line,
      parameters,
      result,
      schemaDigest,
      fields,
      candidates: options.length,
      probes,
      training: training.length,
      heldOut: 1,
      replayed: 1,
      inputs: inputs.map((name) => ({
        name,
        min: 1,
        max: bound(parameters.find((p) => p.alias === name)!.type),
      })),
      outputs: outputs.map((name) => ({ name, min: 1, max: 4096 })),
    })
    if (!supports(await inspectPython(source.file), contract)) throw new Error('PYTHON_CHANGED')
    return { name, origin: 'plugin:python', path: '/' + name, contract }
  }
  return Object.assign(execute, {
    candidates: options.length,
    training: training.length,
    examplesDigest,
  })
}

export async function reviewedSource(file: string, expected: string) {
  const source = await inspectPython(file)
  if (source.sourceDigest !== expected) throw new Error('PYTHON_CHANGED')
  return source
}
export function describePython(c: PythonContract) {
  return (
    'Run reviewed Python function ' +
    c.method +
    ' with ' +
    c.parameters.map((p) => p.alias + ' (' + p.type + ')').join(', ') +
    '. Return ' +
    c.fields.map((f) => f.alias).join(', ') +
    '.'
  )
}
export async function runPython(
  c: PythonContract,
  input: Record<string, string>,
  modules: ReadonlyMap<string, PythonSource>,
) {
  const source = modules.get(c.sourceDigest)
  if (!source || !supports(source, c)) throw new Error('PYTHON_CHANGED')
  const args = argumentsFor(c.parameters, input)
  if (!args) throw new Error('PYTHON_INPUT')
  const answer = extract(c, await callPython(source, c.method, args))
  if (!answer) throw new Error('PYTHON_RESULT')
  return answer
}
