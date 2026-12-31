import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { agreementTool, agreementPlan } from '../dist/generate/agreement.js'
import { refresh } from '../dist/generate/refresh.js'
import { generate } from '../dist/generate/index.js'
import { learned, saveTool } from '../dist/capability.js'
import { learnDataset } from '../dist/dataset/index.js'
import { using } from '../examples/walkthrough/support.mjs'

const text = { type: 'string', minLength: 1, maxLength: 8 }
const shape = (prop, field) => ({
  type: 'object',
  properties: { [prop]: field },
  required: [prop],
  additionalProperties: false,
})
const task = (name, field = text) => ({
  name,
  inputSchema: shape('id', field),
  outputSchema: shape('price', text),
  annotations: { readOnlyHint: true, destructiveHint: false },
})
test('only compatible, explicitly read-only tasks with consistent lessons can be combined', () => {
  const a = task('left', { ...text, enum: ['SUN', 'MOON'] })
  const b = task('right', { ...text, maxLength: 3 })
  const tool = agreementTool('compare', [a, b])
  assert.deepEqual(tool.inputSchema.properties.id, { ...text, maxLength: 3, enum: ['SUN'] })
  for (const other of [
    task('other', { ...text, enum: ['STAR'] }),
    task('right', { type: 'integer' }),
    { ...b, outputSchema: shape('balance', text) },
    { ...b, annotations: { readOnlyHint: true, destructiveHint: true } },
    { ...b, inputSchema: { ...b.inputSchema, required: [] } },
  ])
    assert.throws(() => agreementTool('compare', [a, other]), /AGREEMENT_|BATCH_READ_ONLY/)
  for (const name of ['left', 'rIghT', 'constructor', 'a/b', ''])
    assert.throws(() => agreementTool(name, [a, b]), /NAME_OR_SIZE/)
  assert.throws(() => agreementTool('joint', [a]), /NAME_OR_SIZE/)
  assert.throws(
    () =>
      agreementTool(
        'joint',
        Array.from({ length: 5 }, (_, i) => task('a' + i)),
      ),
    /NAME_OR_SIZE/,
  )
  const first = { name: 'alpha', examples: [{ input: { x: '1' }, output: { r: 'a' } }] }
  const second = { name: 'beta', examples: [{ input: { x: '1' }, output: { r: 'b' } }] }
  assert.throws(() => agreementPlan('compare', [first, second]), /EXAMPLES/)
})

test('two learned double lookups agree exactly or release no value, even after restart and restoration', async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'a2m-agree-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const tools = join(root, 'tools'),
    out = join(root, 'result')
  const read = async (p) => JSON.parse(await readFile(p, 'utf8'))
  const files = [],
    allowDataset = []
  const examples = [
    ['A', 'B', '15', '22'],
    ['B', 'C', '22', '34'],
    ['C', 'A', '34', '15'],
  ].map(([a, b, x, y]) => ({ input: { a, b }, output: { x, y } }))
  for (const [id, extra] of [
    ['one', 'D,7900\nE,115\nF,121'],
    ['two', 'D,9300\nE,115'],
  ]) {
    const data = join(root, id + '.csv'),
      file = join(root, id + '.json')
    await writeFile(data, 'id,price\nA,15\nB,22\nC,34\n' + extra)
    const spec = await learnDataset(data, id)
    await saveTool(tools, learned({ ...spec, origin: 'file:dataset', path: '/' + id }))
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        name: 'quotes_' + id,
        examples,
        maxSteps: 2,
        maxUsesPerTool: 2,
        sources: [{ name: id, kind: 'catalog' }],
      }),
    )
    files.push(file)
    allowDataset.push(data)
  }
  const grants = {
    allowOrigin: [],
    allowWrite: [],
    allowDataset,
    confirmSamples: true,
    agreeAs: 'checked_prices',
  }
  const result = await generate(files, tools, out, grants)
  assert.equal(result.agreement.verification.passed, 3)
  assert.equal(result.dependencies.length, 2)
  const config = async (path) =>
    (await read(join(path, 'agreement.json'))).mcpServers.any2mcp_agreement
  const service = await config(out)
  await using(service, async ({ call, request, client }) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      ['checked_prices'],
    )
    for (const key of ['quotes_one', 'quotes_two', 'one', 'two'])
      assert.equal((await request(key, { a: 'A', b: 'D' })).isError, true)
    for (const [args, error] of [
      [{ a: 'E', b: 'D' }, 'MISMATCH'],
      [{ a: 'F', b: 'B' }, 'UNAVAILABLE'],
      [{ a: 'F', extra: 'D' }, 'INPUT'],
    ]) {
      const r = await request('checked_prices', args)
      assert.equal(r.isError, true)
      assert.equal(r.structuredContent, undefined)
      assert.deepEqual(r.content, [{ type: 'text', text: 'AGREEMENT_' + error }])
    }
    assert.deepEqual(await call('checked_prices', { a: 'E', b: 'A' }), { x: '115', y: '15' })
  })
  await writeFile(join(out, 'quotes_two', 'mcp.json'), '{}')
  await writeFile(join(out, 'report.json'), '{}')
  const next = join(root, 'restored')
  const restored = await refresh(files, out, { ...grants, pin: result.pin, restore: true }, next)
  assert.equal(restored.agreement.verification.passed, 3)
  assert.equal(restored.pin, result.pin)
  await using(await config(next), async ({ call }) => {
    assert.deepEqual(await call('checked_prices', { a: 'E', b: 'B' }), { x: '115', y: '22' })
  })
})
