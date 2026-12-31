import { constants } from 'node:fs'
import { open, readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { identifier } from '../primitives.js'
import { readTemplate } from '../dataset/xlsx.js'
import { snapshot, matches as matchesInstallation } from '../calc/host.js'
import { exportFilter, sourceFilter } from '../calc/catalog.js'
import { program, original, digest } from './grid.js'
import { requireSheet, operand, letter, index } from './formula.js'
import { sheetContract, projection, type SheetContract } from './contract.js'
import { examples, infer, project, leaves, fitting, challenge } from './infer.js'

export type SheetSource = Readonly<{ file: string; sourceDigest: string }>
async function engineDigest() {
  const files = await Promise.all(
    ['formula', 'grid', '../calc/host', '../dataset/xlsx', '../dataset/opc'].map(async (f) =>
      digest(await readFile(new URL(f + '.js', import.meta.url))),
    ),
  )
  return digest([sourceFilter, exportFilter, ...files])
}
async function source(path: string) {
  const file = resolve(path)
  try {
    requireSheet(extname(file).toLowerCase() === '.xlsx', 'SOURCE')
    const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const before = await fd.stat()
      requireSheet(before.isFile() && before.size > 0 && before.size <= 512 * 1024, 'SOURCE')
      const bytes = Buffer.alloc(before.size + 1)
      const { bytesRead } = await fd.read(bytes, 0, bytes.length, 0)
      const after = await fd.stat()
      requireSheet(
        before.size === bytesRead && after.size === bytesRead && after.ctimeMs === before.ctimeMs,
        'SOURCE',
      )
      const data = bytes.subarray(0, bytesRead)
      return { data, grant: Object.freeze({ file, sourceDigest: digest(data) }) }
    } finally {
      await fd.close()
    }
  } catch {
    throw new Error('SHEET_SOURCE')
  }
}
export async function loadSheetSources(files: string[] = []) {
  const sources = new Map<string, SheetSource>()
  for (const path of files) {
    const { grant } = await source(path)
    requireSheet(!sources.has(grant.sourceDigest), 'DUPLICATE_SOURCE')
    sources.set(grant.sourceDigest, grant)
  }
  return sources
}
async function sameSource(grant: SheetSource) {
  const current = await source(grant.file).catch(() => undefined)
  requireSheet(current && current.grant.sourceDigest === grant.sourceDigest, 'CHANGED')
  return current.data
}
async function analyze(data: Buffer) {
  const template = await readTemplate(data)
  const p = program(template)
  return { template, p, originals: original(p, template) }
}
export async function inspectSheet(file: string, show = false) {
  const { data, grant } = await source(file)
  const { p, template, originals } = await analyze(data)
  return {
    sourceDigest: grant.sourceDigest,
    graphDigest: p.graphDigest,
    rows: template.rows.length,
    columns: p.columns.map((c, i) => ({
      column: letter(i),
      kind: c.formula ? 'formula' : 'input',
      dependsOn: c.formula?.refs.map(letter) ?? [],
      inputColumns: c.leaves.map(letter),
      ...(show ? { header: template.headers[i] } : {}),
    })),
    cached: originals.cached,
    conflicts: originals.conflicts,
    ...(show ? { examples: template.rows } : {}),
    authorization: 'none',
  }
}
export async function learnSheet(
  file: string,
  pin: string,
  name: string,
  raw: unknown,
  bindings: string[] = [],
  previous?: SheetContract,
) {
  identifier.parse(name)
  const lesson = examples(raw)
  const examplesDigest = digest([
    lesson.inputs,
    lesson.outputs,
    lesson.items.map((e) => [
      lesson.inputs.map((k) => e.input[k]),
      lesson.outputs.map((k) => e.output[k]),
    ]),
  ])
  requireSheet(
    !previous || (previous.operation === name && previous.examplesDigest === examplesDigest),
    'PREVIOUS',
  )
  const { grant, data } = await source(file)
  const { sourceDigest } = grant
  requireSheet(sourceDigest === pin, 'CHANGED')
  const { p, template, originals } = await analyze(data)
  const { route, candidates } = infer(p, lesson, bindings)
  const { items, inputs, outputs } = lesson
  const training = items.length - 1
  const tests = items.map((e, i) => {
    try {
      const row = project(p, route, inputs, e.input)
      requireSheet(
        route.outs.every((c, j) => row.values[c] === e.output[outputs[j]!]),
        'TRAINING_FAILED',
      )
      return row
    } catch (err) {
      if (i === training) throw new Error('SHEET_HOLDOUT_FAILED')
      throw err
    }
  })
  const engine = await engineDigest()
  await sameSource(grant)
  const app = await snapshot(true)
  requireSheet(app, 'UNAVAILABLE')
  // Rebuild only numbers and supported operations. Never open the original
  // file in Calc or feed a cached answer to the native recalculation.
  await app.calculateSheet([...originals.rows, ...tests.slice(0, -1)])
  await app.calculateSheet([tests[training]!])
  await sameSource(grant)
  const end = await snapshot()
  requireSheet(end && matchesInstallation(app, end) && engine === (await engineDigest()), 'CHANGED')
  const { version, programDigest, registryDigest, isolationDigest } = app
  const layout = {
    sourceDigest,
    graphDigest: p.graphDigest,
    inputs: inputs.map((name) => ({ name, min: 1, max: 7 })),
    inputColumns: route.ins.map(letter),
    outputs: outputs.map((name) => ({ name, min: 1, max: 13 })),
    outputColumns: route.outs.map(letter),
  }
  const contract = sheetContract.parse({
    ...layout,
    provider: 'sheet',
    operation: name,
    projectionDigest: projection(layout),
    engineDigest: engine,
    version,
    programDigest,
    registryDigest,
    isolationDigest,
    training,
    heldOut: 1,
    rows: template.rows.length,
    candidates,
    examplesDigest,
  })
  return {
    declaration: { name, path: '/' + name, origin: 'file:sheet', contract },
    report: {
      name,
      ...(previous
        ? {
            previous: {
              sourceDigest: previous.sourceDigest,
              graphChanged: previous.graphDigest !== p.graphDigest,
              mappingChanged:
                String(previous.inputColumns) !== String(layout.inputColumns) ||
                String(previous.outputColumns) !== String(layout.outputColumns),
            },
          }
        : {}),
      sourceDigest,
      graphDigest: p.graphDigest,
      inputs: inputs.map((name, i) => ({ name, column: layout.inputColumns[i] })),
      outputs: outputs.map((name, i) => ({ name, column: layout.outputColumns[i] })),
      rows: template.rows.length,
      candidates,
      training,
      heldOut: 1,
      conflicts: originals.conflicts,
      authorization: 'none',
    },
  }
}
export async function runSheet(
  contract: SheetContract,
  input: Record<string, string>,
  sources: ReadonlyMap<string, SheetSource>,
) {
  const { ExecutionFailure } = await import('../browser.js')
  try {
    const c = sheetContract.parse(contract)
    const grant = sources.get(c.sourceDigest)
    requireSheet(grant && c.engineDigest === (await engineDigest()), 'CHANGED')
    const names = c.inputs.map((t) => t.name)
    requireSheet(
      Object.keys(input).length === names.length &&
        names.every((n) => operand.safeParse(input[n]).success),
      'INPUT',
    )
    const { p, template, originals } = await analyze(await sameSource(grant))
    const route = { ins: c.inputColumns.map(index), outs: c.outputColumns.map(index) }
    requireSheet(
      p.graphDigest === c.graphDigest &&
        template.rows.length === c.rows &&
        route.outs.every((o) => p.outputs.includes(o) && p.columns[o]!.leaves.length) &&
        String([...route.ins].sort((a, b) => a - b)) === String(leaves(p, route.outs)),
      'CHANGED',
    )
    const row = project(p, route, names, input)
    const app = await snapshot()
    requireSheet(app && matchesInstallation(app, c), 'CHANGED')
    // A fresh synthetic sheet contains one original witness and the new input.
    const [, observed] = await app.calculateSheet([originals.rows[0]!, row])
    const end = await snapshot()
    requireSheet(
      end && matchesInstallation(end, c) && c.engineDigest === (await engineDigest()),
      'CHANGED',
    )
    await sameSource(grant)
    return Object.fromEntries(c.outputs.map(({ name }, i) => [name, observed![route.outs[i]!]!]))
  } catch (e) {
    throw new ExecutionFailure(
      e instanceof Error && /^SHEET_[A-Z_]+$/.test(e.message) ? e.message : 'SHEET_FAILED',
    )
  }
}

export async function compareSheet(
  file: string,
  pin: string,
  raw: unknown,
  bindings: string[] = [],
  show = false,
) {
  const lesson = examples(raw)
  const { grant, data } = await source(file)
  requireSheet(grant.sourceDigest === pin, 'CHANGED')
  const { p } = await analyze(data)
  const { matches, candidates } = fitting(p, lesson, bindings)
  const base = {
    sourceDigest: pin,
    candidates,
    fitting: matches.length,
    authorization: 'none' as const,
  }
  if (matches.length === 1) return { ...base, status: 'unique', question: null }
  const { winner, tried, valid } = challenge(p, lesson, matches)
  if (!winner) return { ...base, status: 'unresolved', tried, valid, question: null }
  const app = await snapshot(true)
  requireSheet(app, 'UNAVAILABLE')
  await sameSource(grant)
  const observed = await app.calculateSheet(winner.rows)
  const end = await snapshot()
  requireSheet(end && matchesInstallation(app, end), 'CHANGED')
  await sameSource(grant)
  return {
    ...base,
    status: 'question',
    tried,
    valid,
    question: {
      ...(show ? { input: winner.input } : {}),
      counts: winner.counts,
      alternatives: matches.map((route, i) => ({
        inputs: Object.fromEntries(lesson.inputs.map((n, j) => [n, letter(route.ins[j]!)])),
        outputs: Object.fromEntries(lesson.outputs.map((n, j) => [n, letter(route.outs[j]!)])),
        ...(show
          ? {
              prediction: Object.fromEntries(
                lesson.outputs.map((n, j) => [n, observed[i]![route.outs[j]!]]),
              ),
            }
          : {}),
      })),
    },
  }
}
