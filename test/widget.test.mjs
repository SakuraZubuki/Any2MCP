import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { loadTools } from '../dist/capability.js'
import { call, withClient } from '../dist/client.js'
import { runtimeFor } from '../dist/server.js'
import { discoverWidget, runWidget, widgetContract } from '../dist/widget/index.js'
import { fixtures } from '../examples/widget/app.mjs'

const example = (value) => ({ input: { value: String(value) }, expected: 'Total ' + value * 2 })
const samples = { training: [example(2), example(7)], heldOut: [example(8)] }
const simple = (action = '', extra = '') => `<!doctype html><meta charset="utf-8">
<input aria-label="Quantity" type="number">
<button type="button">Double</button>
<output>Waiting</output>
${extra}
<script>
const count=document.querySelector('input'), out=document.querySelector('output')
let clicks=0
document.querySelector('button').onclick=()=>{
  try { ${action} } catch {}
  out.textContent=++clicks===1 ? 'Total '+Number(count.value)*2:'Another click'
}
</script>`

test(
  'CLI learns two self-contained calculators and the real MCP client supplies new inputs',
  { timeout: 60000 },
  async (t) => {
    const app = await fixtures()
    t.after(app.close)
    const dir = await mkdtemp(join(tmpdir(), 'any2mcp-widget-test-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const teach = (name, ...extra) =>
      promisify(execFile)(
        process.execPath,
        [
          'dist/cli.js',
          'learn-widget',
          app.origin + '/' + name,
          '--name',
          name,
          '--examples',
          'examples/widget/' + name + '.json',
          '--tools',
          dir,
          ...extra,
        ],
        { timeout: 25000 },
      )
    await assert.rejects(teach('inventory'), /confirm-widget/)
    assert.equal(app.requests.length, 0)
    for (const name of ['inventory', 'labels']) {
      const report = JSON.parse((await teach(name, '--confirm-widget')).stdout)
      assert.equal(report.training, 2)
      assert.equal(report.heldOut, 1)
      assert.equal(report.authorization, 'none')
    }
    await assert.rejects(teach('inventory', '--confirm-widget'), /already exists/)
    assert.equal(app.requests.length, 2)
    const tools = await loadTools(dir)
    const inventory = tools.find((t) => t.name === 'inventory').contract
    const labels = tools.find((t) => t.name === 'labels').contract
    assert.deepEqual(inventory.route, { fields: [1, 0], button: 1, output: 1 })
    assert.deepEqual(labels.route, { fields: [2, 1, 0], button: 0, output: 0 })
    assert.equal(inventory.candidates, 8)
    assert.equal(labels.candidates, 6)
    assert.doesNotMatch(
      JSON.stringify(tools),
      /MINT|clay|<html|Warehouse quantity|18 units|onclick|innerText/,
    )
    for (const route of [
      { ...inventory.route, fields: [0, 0] },
      { ...inventory.route, button: 2 },
      { ...inventory.route, output: 2 },
      { ...inventory.route, selector: 'button' },
    ])
      assert.equal(widgetContract.safeParse({ ...inventory, route }).success, false)
    const policy = { allowOrigin: [app.origin], allowWrite: [] }
    await assert.rejects(runtimeFor(dir, { ...policy, allowOrigin: [] }), /No tools authorized/)
    await assert.rejects(
      runtimeFor(dir, { ...policy, allowWrite: ['inventory'] }),
      /Write permission/,
    )
    await withClient(dir, policy, async (c) => {
      const list = (await c.listTools()).tools
      assert.ok(
        list.every(
          (t) => t.annotations.readOnlyHint === true && t.annotations.destructiveHint === false,
        ),
      )
      assert.deepEqual(await call(c, 'inventory', { stock: '42', held: '13' }), {
        result: '29 units',
      })
      assert.deepEqual(await call(c, 'labels', { batch: '19', prefix: 'bloom', size: 'M' }), {
        result: 'BLOOM-019/M',
      })
      await assert.rejects(call(c, 'inventory', { stock: '42', held: '13', script: 'unexpected' }))
      assert.equal(app.requests.length, 4)
      await assert.rejects(
        call(c, 'labels', { batch: '19', prefix: 'bloom', size: 'XL' }),
        /WIDGET_NO_RESULT/,
      )
      app.pages['/inventory'] = app.pages['/inventory'].replace('Check balance', 'Changed')
      await assert.rejects(call(c, 'inventory', { stock: '42', held: '13' }), /WIDGET_CHANGED/)
    })
    assert.deepEqual(
      app.requests.map((r) => r.path),
      ['/inventory', '/labels', '/inventory', '/labels', '/labels', '/inventory'],
    )
    assert.ok(app.requests.every((r) => r.method === 'GET' && r.cookie === undefined))
  },
)

test(
  'a fresh context per action, real holdouts, ambiguity refusal and value-free errors',
  { timeout: 50000 },
  async (t) => {
    const app = await fixtures()
    t.after(app.close)
    const url = app.origin + '/simple'
    const learn = (examples = samples) => discoverWidget(url, { examples })
    app.pages['/simple'] = simple().replace('<output>Waiting</output>', '<output></output>')
    for (const invalid of [
      { ...samples, training: [example(2)] },
      { ...samples, heldOut: [] },
      { ...samples, heldOut: [example(7)] },
      { ...samples, heldOut: [{ input: { other: '8' }, expected: 'Total 16' }] },
      { ...samples, training: [{ ...example(2), script: 'private_answer' }, example(7)] },
      { ...samples, training: [{ ...example(2), expected: 'Total 14' }, example(7)] },
    ])
      await assert.rejects(learn(invalid), { message: 'WIDGET_EXAMPLES' })
    assert.equal(app.requests.length, 0)
    const spec = await learn()
    assert.deepEqual(await runWidget(spec.origin, spec.path, spec.contract, { value: '41' }), {
      result: 'Total 82',
    })
    assert.equal(app.requests.length, 2)
    await assert.rejects(
      learn({ ...samples, heldOut: [{ input: { value: '8' }, expected: 'private_value' }] }),
      { message: 'WIDGET_HOLDOUT_FAILED' },
    )
    app.pages['/simple'] = simple().replace('Number(count.value)*2', 'Number(count.value)*3')
    await assert.rejects(learn(), { message: 'WIDGET_NO_MATCH' })
    // Both buttons fit every training example. A holdout would break the tie,
    // but the learner must refuse before looking at the holdout's answer.
    app.pages['/simple'] =
      simple('', '<button type="button">Sometimes</button>') +
      `<script>
    document.querySelectorAll('button')[1].onclick=()=>{
      out.textContent=count.value==='8'?'Other':'Total '+Number(count.value)*2
    }
  </script>`
    await assert.rejects(learn(), { message: 'WIDGET_AMBIGUOUS' })
  },
)

test(
  'only the exact anonymous HTML GET reaches the local service, despite attempted side effects',
  { timeout: 90000 },
  async (t) => {
    const app = await fixtures()
    const other = await fixtures()
    t.after(app.close)
    t.after(other.close)
    const url = app.origin + '/isolated'
    const learn = () => discoverWidget(url, { examples: samples })
    for (const wrong of [
      url + '?x=1',
      url + '#fragment',
      url.replace('127.0.0.1', 'localhost'),
      url.replace('//', '//user@'),
      url.replace('/isolated', '/../isolated'),
    ])
      await assert.rejects(discoverWidget(wrong, { examples: samples }))
    assert.equal(app.requests.length, 0)
    for (const response of [
      (res) => res.writeHead(302, { location: other.origin + '/inventory' }).end(),
      (res) =>
        res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'demo=1' }).end(simple()),
      (res) =>
        res.writeHead(200, { 'content-type': 'text/html', refresh: '0;url=/other' }).end(simple()),
      (res) => res.writeHead(200, { 'content-type': 'application/json' }).end('{}'),
      (res) => res.writeHead(200, { 'content-type': 'text/html' }).end('x'.repeat(513 * 1024)),
    ]) {
      app.pages['/isolated'] = response
      await assert.rejects(learn(), { message: 'WIDGET_DOCUMENT' })
    }
    for (const action of [
      "fetch('/write',{method:'POST',body:'test'})",
      "navigator.sendBeacon('/ping','test')",
      "new WebSocket('" + app.origin.replace('http:', 'ws:') + "/live')",
      "open('/popup')",
      "alert('blocked')",
      "location.href='" + other.origin + "/inventory'",
      "history.pushState({},'', '/new')",
      "const a=document.createElement('a');a.href='/export';a.download='out';document.body.append(a);a.click()",
      "new Image().src='" + other.origin + "/pixel'",
      'void navigator.clipboard',
      'void navigator.serviceWorker',
    ]) {
      const before = app.requests.length
      app.pages['/isolated'] = simple(action)
      await assert.rejects(learn(), /WIDGET_DENIED|WIDGET_PAGE/, action)
      assert.equal(app.requests.length, before + 1)
    }
    for (const page of [
      simple().replace('Quantity', 'Password'),
      simple().replace('type="number"', 'type="password"'),
      simple().replace('<output>', '<output hidden>'),
      simple('', '<script src="/external.js"></script>'),
      simple('', '<input type="hidden">'),
      simple('', '<iframe src="/other"></iframe>'),
    ]) {
      app.pages['/isolated'] = page
      await assert.rejects(learn(), /WIDGET_/)
    }
    assert.equal(other.requests.length, 0)
    assert.ok(
      app.requests.every(
        (r) => r.method === 'GET' && r.path === '/isolated' && r.cookie === undefined,
      ),
    )
  },
)
