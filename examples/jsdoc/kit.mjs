import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { libraries } from './checks.mjs'

const require = createRequire(new URL('../../package.json', import.meta.url))
const catalog = ['--tools', 'tools']
export const flags = (flag, values) => Array.from(new Set(values)).flatMap((value) => [flag, value])
export const authorize = (entries) => [
  ...flags(
    '--allow-jsdoc',
    entries.map((e) => e.file),
  ),
  ...flags(
    '--allow-export',
    entries.map((e) => e.method),
  ),
]

export function checkScope(service, entries, pin) {
  const args = service.args
  const values = (flag) => args.filter((_, i) => args[i - 1] === flag).sort()
  assert.deepEqual(values('--only'), entries.map((e) => e.name).sort())
  assert.deepEqual(values('--pin'), [pin])
  assert.deepEqual(values('--allow-jsdoc'), [...new Set(entries.map((e) => e.file))].sort())
  assert.deepEqual(values('--allow-export'), [...new Set(entries.map((e) => e.method))].sort())
  assert.ok(
    args.every((a) => !a.startsWith('--allow-') || a === '--allow-jsdoc' || a === '--allow-export'),
  )
}

// The authorization list always comes from the reviewed fixture, never
// from an exported profile or a live module's list of available methods.
export function jsdocEntries(root) {
  return libraries.flatMap(({ id, operations, sha256 }) =>
    operations.map((op) => ({
      ...op,
      file: join(root, id + '.js'),
      sourceDigest: sha256,
    })),
  )
}
export const jsdocCount = libraries.reduce((n, lib) => n + lib.operations.length, 0)
export function jsdocTrial({ trial }) {
  const input = Object.fromEntries(trial.args.map((arg, i) => ['arg' + (i + 1), String(arg)]))
  return [input, { result: String(trial.expected) }]
}

export async function teachJsdoc(root, run, save, negativeLessons) {
  const operations = new Map()
  const totals = []
  for (const { id, version, sha256, operations: lessons } of libraries) {
    // Resolve the reviewed dev dependencies from the checkout, even when the
    // CLI under test is an independent install in the caller's working directory.
    const bytes = await readFile(require.resolve(id))
    assert.equal(
      createHash('sha256').update(bytes).digest('hex'),
      sha256,
      id + '@' + version + ' changed',
    )
    const file = join(root, id + '.js')
    await writeFile(file, bytes, { flag: 'wx', mode: 0o600 })
    const preview = await run('inspect-jsdoc', file)
    assert.equal(preview.sourceDigest, sha256)
    assert.equal(preview.authorization, 'none')
    assert.equal(preview.groups.length, lessons.length)
    await save(id + '-preview.json', preview)
    const tools = []
    const seen = new Set()
    for (const entry of lessons) {
      const { name, method, check } = entry
      const matches = preview.groups.filter(
        (g) =>
          g.method === method &&
          g.result === typeof check.expected &&
          g.types.length === check.args.length &&
          g.types.every((type, i) => type === typeof check.args[i]),
      )
      assert.equal(matches.length, 1, name)
      const [group] = matches
      assert.ok(group.examples >= 2, name)
      assert.ok(!seen.has(group.id) && !operations.has(name))
      seen.add(group.id)
      tools.push({ name, group: group.id, checks: [check] })
      operations.set(name, { ...entry, file, training: group.examples })
    }
    const plan = id + '-plan.json'
    await save(plan, { version: 1, tools })
    if (id === 'inflection' && negativeLessons)
      await negativeLessons(
        file,
        preview.sourceDigest,
        tools.find((t) => t.name === 'js_pluralize'),
      )
    const methods = lessons.map((e) => e.method)
    const result = await run(
      'learn-jsdoc',
      file,
      '--plan',
      plan,
      '--pin',
      preview.sourceDigest,
      '--confirm-jsdoc',
      ...flags('--allow-export', methods),
      ...catalog,
    )
    assert.equal(result.sourceDigest, preview.sourceDigest)
    assert.equal(result.authorization, 'none')
    assert.equal(result.verified, tools.length)
    assert.deepEqual(result.tools.map((t) => t.name).sort(), tools.map((t) => t.name).sort())
    for (const t of result.tools) {
      const entry = operations.get(t.name)
      const group = preview.groups.find((g) => g.id === t.group)
      assert.equal(t.group, tools.find((pair) => pair.name === t.name).group)
      assert.deepEqual(t.lines, group.lines)
      assert.deepEqual(t.answerLines, group.answerLines)
      assert.equal(t.method, entry.method)
      assert.equal(t.training, entry.training)
      assert.equal(t.heldOut, 1)
    }
    await save(id + '-learned.json', result)
    totals.push({
      library: id,
      version,
      blocks: preview.blocks,
      examples: preview.examples,
      methods: new Set(methods).size,
      tools: tools.length,
      training: result.tools.reduce((count, t) => count + t.training, 0),
    })
  }

  return { operations, totals }
}
export async function includeJsdoc(root, run, save) {
  const { operations, totals } = await teachJsdoc(root, run, save)
  await save('jsdoc-kit.json', totals)
  return authorize([...operations.values()])
}
