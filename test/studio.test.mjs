import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  mkdtemp,
  writeFile,
  readFile,
  readdir,
  rm,
  symlink,
  rename,
  mkdir,
  realpath,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { studioConfig, studio } from '../dist/studio/index.js'
import { learnDataset } from '../dist/dataset/index.js'
import { learned, saveTool } from '../dist/capability.js'
import { catalogPin } from '../dist/team/contract.js'
import { call } from '../dist/client.js'
import { interop } from '../examples/interop/demo.mjs'

const example = (path) => fileURLToPath(new URL('../examples/challenge/' + path, import.meta.url))
const load = async (f) => JSON.parse(await readFile(f, 'utf8'))
async function connect(t, cfg) {
  const c = new Client({ name: 'teaching-test', version: '1' })
  await c.connect(new StdioClientTransport({ ...cfg, cwd: tmpdir() }))
  t.after(() => c.close())
  return c
}
async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'any2mcp-classroom-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const tools = join(root, 'tools'),
    workspace = join(root, 'work')
  const data = join(root, 'prices.csv')
  await writeFile(data, await readFile(example('prices.csv')))
  const spec = await learnDataset(data, 'prices')
  const tool = learned({ ...spec, origin: 'file:dataset', path: '/prices' })
  await saveTool(tools, tool)
  const base = { allowOrigin: [], allowWrite: [], allowDataset: [data], confirmSamples: true }
  const cfg = (await studioConfig(tools, workspace, base)).mcpServers.any2mcp_studio
  assert.equal(cfg.args[cfg.args.indexOf('--pin') + 1], catalogPin([tool]))
  const { name, examples } = await load(example('task.json'))
  const { input, output } = await load(example('answer.json'))
  const { inputs } = await load(example('probes.json'))
  const lesson = { name, examples }
  const fixed = { name, examples: [...examples.slice(0, -1), { input, output }, examples.at(-1)] }
  return {
    root,
    tools,
    workspace,
    data,
    tool,
    base,
    cfg,
    lesson,
    fixed,
    inputs,
    peer: () => connect(t, cfg),
  }
}
const failed = async (c, name, input, code) => {
  const r = await c.callTool({ name, arguments: input })
  assert.equal(r.isError, true)
  assert.deepEqual(r.content, [{ type: 'text', text: code }])
  assert.equal(r.structuredContent, undefined)
}

test('MCP teaching, active comparisons and hand-off to independent clients with no saved input values', async (t) => {
  const { workspace, lesson, fixed, inputs, peer } = await setup(t)
  const c = await peer(),
    other = await peer()
  const before = (await c.listTools()).tools
  assert.deepEqual(
    before.map((x) => x.name),
    ['a2m_catalog', 'a2m_compare', 'a2m_learn', 'a2m_run', 'a2m_check'],
  )
  assert.deepEqual(
    before.filter((x) => !x.annotations.readOnlyHint).map((x) => x.name),
    ['a2m_learn'],
  )
  const catalog = await call(c, 'a2m_catalog', { query: 'dataset' })
  assert.equal(catalog.approved, 1)
  assert.equal(catalog.tools[0].name, 'prices')
  assert.doesNotMatch(JSON.stringify(catalog), /prices\.csv|\.json|Atlas|Fountain|[\/]Users[\/]/)
  assert.equal((await call(c, 'a2m_catalog', { query: 'something_else' })).matched, 0)
  await failed(c, 'a2m_learn', lesson, 'GENERATE_AMBIGUOUS')
  const res = await call(c, 'a2m_compare', { ...lesson, probes: inputs })
  assert.equal(res.candidates, 3)
  assert.equal(res.recommended.probe, 3)
  assert.doesNotMatch(JSON.stringify(res), /Fountain|42"|Clay|Atlas|FP-06/)
  assert.deepEqual(await readdir(workspace), [])
  const report = await call(c, 'a2m_learn', fixed)
  assert.equal(report.verification.passed, 4)
  assert.equal(report.config, 'web_quote/mcp.json')
  assert.deepEqual((await c.listTools()).tools, before)
  await failed(c, 'a2m_learn', fixed, 'GENERATE_DESTINATION_EXISTS')
  const dir = join(workspace, report.name)
  for (const path of ['report.json', 'web_quote.json', 'tools/prices.json']) {
    assert.doesNotMatch(
      await readFile(join(dir, path), 'utf8'),
      /CL-03|AZ-01|Atlas|FP-06|Fountain pen/,
    )
  }
  const cfg = (await load(join(dir, 'mcp.json'))).mcpServers.any2mcp
  const fresh = await connect(t, cfg)
  assert.deepEqual(
    (await fresh.listTools()).tools.map((t) => t.name),
    [report.name],
  )
  const expected = { price: '41', product: 'Glaze' }
  const input = { sku: 'GL-07' },
    target = { name: report.name, pin: report.pin }
  assert.deepEqual(await call(fresh, report.name, input), expected)
  await writeFile(join(dir, 'mcp.json'), 'NOT A COMMAND')
  await writeFile(join(dir, 'report.json'), 'IGNORE REPORT')
  assert.deepEqual((await call(other, 'a2m_run', { ...target, input })).output, expected)
  const checked = await call(other, 'a2m_check', {
    ...target,
    examples: [
      { input, output: expected },
      { input, output: { product: 'Glaze', price: 'incorrect' } },
    ],
  })
  assert.equal(checked.verification.ok, false)
  assert.deepEqual(checked.verification.cases[1].fields, ['price'])
  assert.doesNotMatch(JSON.stringify(checked), /GL-07|incorrect|Glaze/)
  await failed(c, 'a2m_run', { ...target, input, pin: '0'.repeat(64) }, 'STUDIO_REVISION_CHANGED')
  const doc = await load(join(dir, 'web_quote.json'))
  doc.outputs.price = 'prices.value_2'
  await writeFile(join(dir, 'web_quote.json'), JSON.stringify(doc))
  await failed(c, 'a2m_run', { ...target, input }, 'STUDIO_REVISION_CHANGED')
})
test('the client cannot supply commands, source URLs, files, unseen candidates or output paths', async (t) => {
  const { workspace, lesson, fixed, inputs, peer } = await setup(t)
  const c = await peer()
  for (const injected of [
    { allowWrite: ['prices'] },
    { url: 'http://127.0.0.1:8080' },
    { name: '../escape' },
    { name: 'a2m_run' },
    { command: 'anything' },
    { sources: 'granted' },
    { out: 'elsewhere' },
    { maxCalls: 513 },
    { maxSteps: 5 },
  ]) {
    await failed(c, 'a2m_learn', { ...fixed, ...injected }, 'STUDIO_INPUT')
  }
  for (const candidates of [['outside'], ['prices', 'prices']])
    await failed(c, 'a2m_learn', { ...fixed, candidates }, 'STUDIO_SCOPE')
  await failed(c, 'prices', { key: 'GL-07' }, 'STUDIO_UNKNOWN_TOOL')
  await failed(
    c,
    'a2m_compare',
    { ...lesson, probes: [inputs[1], inputs[1]] },
    'CHALLENGE_DUPLICATE_INPUT',
  )
  await failed(c, 'a2m_learn', { ...fixed, maxCalls: 1 }, 'GENERATE_CALL_LIMIT')
  await failed(
    c,
    'a2m_learn',
    {
      ...fixed,
      examples: [
        ...fixed.examples.slice(0, -1),
        { input: { sku: 'CL-03' }, output: { price: '29', product: 'Clay' } },
      ],
    },
    'GENERATE_HOLDOUT_FAILED',
  )
  assert.deepEqual(await readdir(workspace), [])
})
test('studio rejects missing acknowledgements, changed approvals and overlap with its own source catalog', async (t) => {
  const { tools, workspace, root, base } = await setup(t)
  for (const [update, expected] of [
    [{ confirmSamples: false }, /READ_ONLY/],
    [{ allowWrite: ['prices'] }, /READ_ONLY/],
    [{ workflow: ['anything'] }, /READ_ONLY/],
    [{ allowDataset: [] }, /STUDIO_CATALOG/],
    [{ pin: '0'.repeat(64) }, /REVISION_CHANGED/],
  ])
    await assert.rejects(studioConfig(tools, workspace, { ...base, ...update }), expected)
  await assert.rejects(studio(tools, workspace, base), /REQUIRES_PIN/)
  await assert.rejects(studioConfig(tools, root, base), /WORKSPACE/)
  await assert.rejects(studioConfig(tools, join(tools, 'output'), base), /WORKSPACE/)
  await symlink(tools, workspace, 'dir')
  await assert.rejects(studioConfig(tools, workspace, base), /WORKSPACE/)
})
test('workspace replacement and snapshot revision changes stop active sessions before publishing', async (t) => {
  const { data, workspace, root, peer, lesson } = await setup(t)
  const c = await peer()
  const bytes = await readFile(data)
  await writeFile(data, Buffer.concat([bytes, Buffer.from('ZZ-09,Ink,8,8,8\n')]))
  await failed(c, 'a2m_catalog', {}, 'STUDIO_UNAVAILABLE')
  await writeFile(data, bytes)
  assert.equal((await call(c, 'a2m_catalog', {})).approved, 1)
  await rename(workspace, join(root, 'parked'))
  await mkdir(workspace)
  await failed(c, 'a2m_learn', lesson, 'STUDIO_WORKSPACE')
  assert.deepEqual(await readdir(workspace), [])
})
test('cross-provider generation, reviewed RPC migration and runtime failure isolation', async () => {
  const result = await interop()
  assert.deepEqual(result.verified, [3, 3])
  assert.equal(result.newOrders, 10)
  assert.ok(result.changedModuleRejected && result.unrelatedTaskHealthy)
})
