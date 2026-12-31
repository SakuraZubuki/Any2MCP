import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, writeFile, rm, lstat, symlink, readFile } from 'node:fs/promises'
import { commands, using } from '../examples/walkthrough/support.mjs'
import { loadTools, learned, saveTool, capability } from '../dist/capability.js'
import { jsdocContract, decode } from '../dist/jsdoc/contract.js'
import { inspectJsdoc, prepareJsdoc, runJsdoc } from '../dist/jsdoc/index.js'
import { loadJsdocSources } from '../dist/jsdoc/engine.js'
import { resolveGrants } from '../dist/grants.js'
import { withClient, call } from '../dist/client.js'
import { runtimeFor } from '../dist/server.js'
import { generate } from '../dist/generate/index.js'
import { refresh } from '../dist/generate/refresh.js'

const code = `/**
 * @example
 * kit.format('plum', 2, true); // => 'PLUM-2'
 * kit.format('red apple', 7, false); // => 'red apple-7'
 * kit.format('plum', 2, true); // => 'PLUM-2'
 * kit.format('x'); // => 'x'
 * kit.format('y'); // => 'y'
 * kit.fee(8); // => 16
 * kit.fee(12); // => 24
 */
let calls=0
exports.format=(s,n,upper)=>
 ++calls===1?(n===undefined?s:(upper?s.toUpperCase():s)+'-'+n):'old'
exports.fee=n=>n*2
`
const format = { args: ['slate', 5, true], expected: 'SLATE-5' }
const fee = { args: [3], expected: 6 }
async function source(t, content = code) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-jsdoc-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const file = join(dir, 'module.cjs'),
    tools = join(dir, 'tools')
  await writeFile(file, content)
  const preview = await inspectJsdoc(file)
  const lesson = (check, name, method, count) => ({
    name,
    group: preview.groups.find((g) => g.method === method && g.types.length === count)?.id,
    checks: [check],
  })
  const plan = {
    version: 1,
    tools: [lesson(format, 'caption', 'format', 3), lesson(fee, 'fare', 'fee', 1)],
  }
  const prepare = (patch = plan, allowed = ['format', 'fee']) =>
    prepareJsdoc(file, preview.sourceDigest, allowed, patch)
  const policy = {
    allowWrite: [],
    allowOrigin: [],
    allowJsdoc: [file],
    allowExport: ['format', 'fee'],
  }
  return { dir, file, tools, preview, prepare, plan, policy }
}
test('static preview discloses locations by default, values only on request; no module loading during inspection', async (t) => {
  const { file, preview, prepare } = await source(t, "throw new Error('hidden-state')\n" + code)
  assert.equal(preview.examples, 7)
  assert.equal(preview.groups.length, 3)
  assert.equal(preview.groups[0].examples, 2)
  assert.deepEqual(preview.groups[0].lines, [4, 5])
  assert.ok(preview.rejected.some((r) => r.reason === 'DUPLICATE'))
  assert.doesNotMatch(JSON.stringify(preview), /plum|SLATE|red apple|hidden-state|module.cjs/)
  assert.equal((await inspectJsdoc(file, true)).groups[0].rows[0].args[0], 'plum')
  await loadJsdocSources([file])
  await assert.rejects((await prepare()).learn(), { message: 'JSDOC_EXECUTION' })
})
test('conflicting documentation or duplicate rows cannot manufacture evidence', async (t) => {
  const { preview } = await source(
    t,
    code.replace("'PLUM-2'", "'wrong'").replace('kit.fee(12); // => 24', 'kit.fee(8); // => 16'),
  )
  assert.deepEqual(
    preview.groups.map((g) => g.types),
    [['string']],
  )
  for (const reason of ['CONFLICT', 'INSUFFICIENT'])
    assert.ok(preview.rejected.some((r) => r.reason === reason))
})
test('preflight rejects changed files, unsupported or duplicate sources, duplicate names, reused evidence and incomplete permissions', async (t) => {
  const { file, preview, plan, prepare, dir } = await source(t)
  const copy = join(dir, 'copy.js')
  await writeFile(copy, code)
  await symlink(copy, join(dir, 'link.js'))
  await assert.rejects(inspectJsdoc(join(dir, 'link.js')), /JSDOC_SOURCE/)
  await assert.rejects(loadJsdocSources([file, copy]), /JSDOC_DUPLICATE_SOURCE/)
  await assert.rejects(prepareJsdoc(file, 'f'.repeat(64), ['format', 'fee'], plan), /JSDOC_CHANGED/)
  for (const grant of [[], ['fee'], ['fee', 'format', 'extra']])
    await assert.rejects(prepare(plan, grant), /JSDOC_APPROVAL/)
  const [a, b] = plan.tools
  for (const replacement of [
    { ...b, name: a.name.toUpperCase() },
    { ...b, group: a.group },
    { ...b, script: 'bad' },
  ])
    await assert.rejects(prepare({ ...plan, tools: [a, replacement] }), /JSDOC_PLAN/)
  for (const checks of [
    [fee, fee],
    [{ args: [12], expected: 24 }],
    [{ args: ['13'], expected: 26 }],
    [{ args: [13], expected: true }],
  ]) {
    await assert.rejects(prepare({ ...plan, tools: [a, { ...b, checks }] }), /JSDOC_CHECK/)
  }
  const ready = await prepare()
  await writeFile(file, code + '// changed')
  await assert.rejects(ready.learn(), /JSDOC_CHANGED/)
  assert.notEqual((await inspectJsdoc(file)).groups[0].id, preview.groups[0].id)
})
test('CLI does not publish the first tool if a later independent check fails', async (t) => {
  const { file, tools, dir, preview, plan } = await source(t)
  const { run, save } = commands(dir)
  plan.tools[1].checks[0] = { args: [6], expected: 100 }
  await save('bad.json', plan)
  const learn = (...opts) =>
    run(
      'learn-jsdoc',
      file,
      '--tools',
      tools,
      '--pin',
      preview.sourceDigest,
      '--allow-export',
      'format',
      '--allow-export',
      'fee',
      '--plan',
      'bad.json',
      ...opts,
    )
  await assert.rejects(learn(), /confirm-jsdoc/)
  await assert.rejects(learn('--confirm-jsdoc'), /JSDOC_HOLDOUT_FAILED/)
  await assert.rejects(lstat(tools), { code: 'ENOENT' })
})
test('trusted computation must match all documented rows and yield primitive, synchronous results', async (t) => {
  for (const [replacement, error] of [
    ['n*3', 'JSDOC_TRAINING_FAILED'],
    ['String(n*2)', 'JSDOC_TRAINING_FAILED'],
    ['Promise.resolve(n*2)', 'JSDOC_EXECUTION'],
    ['({amount:n*2})', 'JSDOC_EXECUTION'],
    ['require("path")', 'JSDOC_EXECUTION'],
  ]) {
    const { prepare } = await source(t, code.replace('n*2', replacement))
    await assert.rejects((await prepare()).learn(), { message: error })
  }
  const { prepare } = await source(
    t,
    code.replace(
      'exports.fee=n=>n*2',
      "Object.defineProperty(exports,'fee',{get(){return n=>n*2}})",
    ),
  )
  await assert.rejects((await prepare()).learn(), /JSDOC_EXECUTION/)
})
test('typed primitive contract is canonical, bounded and preserves whitespace', () => {
  for (const s of ['1.0', '+1', '-0', ' 2', '01', '0x1', '.2', '1e4', '0.0000001', '100001'])
    assert.equal(decode('number', s), undefined)
  for (const s of ['17', '-3.4', '0.000001', '-100000'])
    assert.equal(decode('number', s), Number(s))
  assert.equal(decode('boolean', '0'), undefined)
  assert.equal(decode('boolean', 'false'), false)
  assert.equal(decode('string', ' x '), ' x ')
  for (const s of ['', '🪨'.repeat(513), '\0', '\ud800'])
    assert.equal(decode('string', s), undefined)
})
test('real MCP consumes only a reviewed export and detects drift without sharing context or examples', async (t) => {
  const { file, tools, prepare, policy } = await source(t)
  const batch = await (await prepare()).learn()
  for (const tool of batch.declarations) await saveTool(tools, learned(tool))
  const all = await loadTools(tools),
    caption = all.find((t) => t.name === 'caption')
  const c = caption.contract
  assert.doesNotMatch(JSON.stringify(all), /plum|slate|apple|exports\.|module\.cjs/i)
  assert.equal(
    capability.safeParse({ ...caption, contract: { ...c, method: 'other' } }).success,
    false,
  )
  for (const patch of [
    { inputs: [] },
    { types: ['string'] },
    { lines: [9, 4] },
    { training: 3 },
    { answerLines: [3, 9] },
    { outputs: [{ name: 'result', min: 1, max: 4096 }] },
  ])
    assert.equal(jsdocContract.safeParse({ ...c, ...patch }).success, false)
  const sources = await loadJsdocSources([file])
  for (const patch of [
    { version: '99.99.99' },
    { method: 'other' },
    { engineDigest: '0'.repeat(64) },
    { group: '0'.repeat(64) },
  ])
    await assert.rejects(
      runJsdoc({ ...c, ...patch }, { arg1: 'blue', arg2: '2', arg3: 'true' }, sources),
      /JSDOC_CHANGED/,
    )
  const grants = await resolveGrants(policy)
  assert.deepEqual(grants.scope([caption]).allowExport, ['format'])
  await assert.rejects(runtimeFor(tools, { ...policy, allowExport: [] }), /No tools authorized/)
  await assert.rejects(runtimeFor(tools, { ...policy, allowJsdoc: [] }), /No tools authorized/)
  await assert.rejects(
    runtimeFor(tools, { ...policy, allowWrite: ['caption'] }),
    /Write permission/,
  )
  await withClient(tools, { ...policy, allowExport: ['format'] }, async (client) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      ['caption'],
    )
    const invoke = (v, n = '3', b = 'true') =>
      call(client, 'caption', { arg1: v, arg2: n, arg3: b })
    assert.deepEqual(await invoke('maple'), { result: 'MAPLE-3' })
    assert.deepEqual(await invoke('ash', '4', 'false'), { result: 'ash-4' })
    await assert.rejects(invoke('birch', '01'), /JSDOC_INPUT/)
    await assert.rejects(invoke('birch', '2', 'yes'), /JSDOC_INPUT/)
    await writeFile(file, code + '// changed')
    await assert.rejects(invoke('maple'), /JSDOC_CHANGED/)
    await writeFile(file, code)
    assert.deepEqual(await invoke('yew'), { result: 'YEW-3' })
  })
})

test('batch gateway scopes shared documented functions and can recheck both tasks', async (t) => {
  const { dir, tools, prepare, policy } = await source(t)
  for (const tool of (await (await prepare()).learn()).declarations)
    await saveTool(tools, learned(tool))
  const names = ['fare_north', 'fare_south']
  const files = await Promise.all(
    names.map(async (name, i) => {
      const file = join(dir, name + '.json')
      await writeFile(
        file,
        JSON.stringify({
          version: 1,
          name,
          sources: [{ kind: 'catalog', name: 'fare' }],
          examples: [5, 7, 9].map((n) => ({
            input: { n: String(n + i) },
            output: { total: String((n + i) * 2) },
          })),
        }),
      )
      return file
    }),
  )
  const out = join(dir, 'bundles')
  const grants = { ...policy, confirmSamples: true }
  const report = await generate(files, tools, out, grants)
  const config = JSON.parse(await readFile(join(out, 'gateway.json'), 'utf8')).mcpServers.any2mcp
  assert.ok(config.args.includes('fee') && !config.args.includes('format'))
  await using(config, async ({ client, call }) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      names,
    )
    for (const name of names) assert.deepEqual(await call(name, { n: '13' }), { total: '26' })
  })
  assert.equal((await refresh(files, out, { ...grants, pin: report.pin })).status, 'healthy')
})
