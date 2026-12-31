import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { previewAdapt, adapt } from '../dist/adapt/index.js'
import { using } from '../examples/walkthrough/support.mjs'
import { learnWeb, previewWeb } from '../dist/adapt/web.js'
import { saveTool } from '../dist/capability.js'
import { call, withClient } from '../dist/client.js'

const table = `<!doctype html><meta charset="utf-8">
<table><tr><th>Product</th><th>Lane</th><th>Units</th></tr>
<tr><td>P13</td><td>East</td><td>13</td></tr>
<tr><td>P24</td><td>West</td><td>24</td></tr>
<tr><td>P35</td><td>South</td><td>35</td></tr>
<tr><td>P46</td><td>North</td><td>46</td></tr></table>
<script>document.body.replaceChildren();fetch('/never')</script>`
const lookup = ['East', 'West', 'South'].map((side, i) => {
  const count = String(13 + i * 11)
  return { input: { product: 'P' + count }, output: { count, side } }
})
const widget = `<!doctype html><label>Quantity <input type="number"></label>
<button type="button">Double</button><output>Waiting</output>
<script>
 document.querySelector('button').onclick=()=>{
   document.querySelector('output').value=2*document.querySelector('input').value
 }
</script>`
const wizard = `<!doctype html><button type="button">Select size</button>
<section hidden><label>Length <input type="number"></label><button type="button">Double</button></section>
<output hidden></output>
<script>
 const [openBtn,runBtn]=document.querySelectorAll('button')
 const panel=document.querySelector('section'),answer=document.querySelector('output')
 openBtn.onclick=()=>{openBtn.hidden=true;panel.hidden=false}
 runBtn.onclick=()=>{
   panel.hidden=true
   answer.value=2*document.querySelector('input').value
   answer.hidden=false
 }
</script>`
const quantity = (n) => ({ input: { quantity: String(n) }, output: { total: String(2 * n) } })
const samples = [3, 5, 7].map(quantity)
const hash = (s) => createHash('sha256').update(s).digest('hex')
async function fixture(t) {
  const pages = new Map([
    ['/table', table],
    ['/widget', widget],
    ['/wizard', wizard],
  ])
  const requests = []
  const server = createServer((req, res) => {
    requests.push({
      path: req.url,
      method: req.method,
      authorization: req.headers.authorization,
      cookie: req.headers.cookie,
    })
    if (req.url === '/move') return res.writeHead(302, { location: '/never' }).end()
    const source = pages.get(req.url)
    if (!source) return res.writeHead(404).end()
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(typeof source === 'function' ? source() : source)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  const origin = 'http://127.0.0.1:' + server.address().port
  return { pages, requests, origin }
}

test('one script-disabled GET recognizes each family, with no source or example values in the preview', async (t) => {
  const { pages, requests, origin } = await fixture(t)
  for (const [path, provider] of [
    ['table-examples/catalog', 'table'],
    ['widget/labels', 'widget'],
    ['widget/inventory', 'widget'],
    ['wizard/print', 'wizard'],
  ]) {
    const text = await readFile(new URL('../examples/' + path + '.html', import.meta.url), 'utf8')
    pages.set('/page', text)
    assert.deepEqual(await previewWeb(origin + '/page'), { provider, sourceDigest: hash(text) })
    assert.deepEqual(requests.splice(0), [
      { path: '/page', method: 'GET', authorization: undefined, cookie: undefined },
    ])
  }
})

test(
  'all three providers learn aliases and perform a new read-only MCP call',
  { timeout: 60000 },
  async (t) => {
    const { requests, origin } = await fixture(t)
    const dir = await mkdtemp(join(tmpdir(), 'any2mcp-adapt-web-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    for (const [kind, examples] of [
      ['table', lookup],
      ['widget', samples],
      ['wizard', samples],
    ]) {
      const url = origin + '/' + kind
      const preview = await previewWeb(url)
      const tool = await learnWeb(url, 'demo_' + kind, examples, preview)
      const c = tool.contract
      assert.equal(c.provider, kind)
      assert.deepEqual(
        c.inputs.map((f) => f.name),
        [kind === 'table' ? 'key' : 'quantity'],
      )
      assert.deepEqual(
        c.outputs.map((f) => f.name),
        kind === 'table' ? ['count', 'side'] : ['result'],
      )
      if (kind === 'table') assert.equal(c.projection.heldOut, 1)
      else {
        assert.equal(c.documentDigest, preview.sourceDigest)
        assert.equal(c.training, 2)
        assert.equal(c.heldOut, 1)
      }
      assert.deepEqual(
        requests.splice(0).map((r) => r.path),
        Array(kind === 'table' ? 3 : 2).fill('/' + kind),
      )
      await saveTool(dir, tool)
    }
    await withClient(dir, { allowOrigin: [origin], allowWrite: [] }, async (client) => {
      const tools = (await client.listTools()).tools
      assert.equal(tools.length, 3)
      assert.ok(tools.every((t) => t.annotations.readOnlyHint))
      assert.deepEqual(await call(client, 'demo_table', { key: 'P46' }), {
        count: '46',
        side: 'North',
      })
      for (const name of ['demo_widget', 'demo_wizard'])
        assert.deepEqual(await call(client, name, { quantity: '9' }), { result: '18' })
    })
    assert.deepEqual(
      requests.map((r) => r.path),
      ['/table', '/widget', '/wizard'],
    )
  },
)

test('ambiguous, incomplete, sensitive and linked pages cannot trigger a fallback or a second request', async (t) => {
  const { pages, requests, origin } = await fixture(t)
  for (const bad of [
    origin + '/?q=1',
    origin + '/table#id',
    origin.replace('127.0.0.1', 'localhost') + '/table',
    origin.replace('http:', 'https:') + '/table',
    origin.replace('http://', 'http://name@') + '/table',
    'http://127.0.0.1:80/table',
  ])
    await assert.rejects(previewWeb(bad), { message: 'ADAPT_WEB_TARGET' })
  assert.equal(requests.length, 0)
  await assert.rejects(previewWeb(origin + '/move'), { message: 'ADAPT_WEB_DOCUMENT' })
  assert.deepEqual(
    requests.splice(0).map((r) => r.path),
    ['/move'],
  )
  for (const [html, code] of [
    [table + widget, 'AMBIGUOUS'],
    [widget + '<button hidden type="button">Next</button>', 'AMBIGUOUS'],
    [widget.replace('Quantity', 'Password'), 'UNSUPPORTED'],
    [table.replace('Product', 'Phone'), 'UNSUPPORTED'],
    [widget + '<script src="/never"></script>', 'UNSUPPORTED'],
    ['<script>document.body.innerHTML="<button>Next</button>"</script>', 'UNSUPPORTED'],
  ]) {
    pages.set('/case', html)
    await assert.rejects(previewWeb(origin + '/case'), { message: 'ADAPT_WEB_' + code })
    assert.deepEqual(
      requests.splice(0).map((r) => r.path),
      ['/case'],
    )
  }
})

test('a changed document is refused before page code can run, including a fresh table holdout', async (t) => {
  const { pages, requests, origin } = await fixture(t)
  for (const provider of ['widget', 'wizard', 'table']) {
    const path = '/' + provider
    const preview = await previewWeb(origin + path)
    pages.set(path, pages.get(path) + '<script>throw Error("should never execute")</script>')
    await assert.rejects(
      learnWeb(origin + path, 'inspect', provider === 'table' ? lookup : samples, preview),
      { message: 'ADAPT_WEB_CHANGED' },
    )
    assert.deepEqual(
      requests.splice(0).map((r) => r.path),
      [path, path],
    )
  }
  let n = 0
  pages.set('/catalog', () => (++n === 3 ? table + ' ' : table))
  const preview = await previewWeb(origin + '/catalog')
  await assert.rejects(learnWeb(origin + '/catalog', 'lookup', lookup, preview), {
    message: 'ADAPT_WEB_CHANGED',
  })
  assert.equal(n, 3)
})

test('a holdout cannot break a training tie; wrong aliases and excess rows stop before script execution', async (t) => {
  const { pages, origin, requests } = await fixture(t)
  const url = origin + '/widget'
  pages.set(
    '/widget',
    widget
      .replace('<output>Waiting</output>', '<output>Waiting</output><output>Pending</output>')
      .replace(
        "document.querySelector('output').value=",
        "document.querySelectorAll('output')[1].value=document.querySelector('input').value==='7'?'0':2*document.querySelector('input').value;document.querySelector('output').value=",
      ),
  )
  const preview = await previewWeb(url)
  await assert.rejects(learnWeb(url, 'demo', samples, preview), { message: 'WIDGET_AMBIGUOUS' })
  assert.equal(requests.length, 2)
  for (const rows of [
    samples.map((s) => ({ ...s, output: { ...s.output, extra: '1' } })),
    [samples[0], samples[1], { input: { quantity: '7' }, output: { other: '14' } }],
    Array.from({ length: 8 }, (_, i) => quantity(i + 1)),
  ])
    await assert.rejects(learnWeb(url, 'demo', rows, preview), /ADAPT_(WEB_SHAPE|EXAMPLES)/)
  assert.equal(requests.length, 2)
})

test(
  'one lesson migrates from a widget to a wizard while both published SDK clients keep the same business fields',
  { timeout: 180000 },
  async (t) => {
    const { origin, requests } = await fixture(t)
    const dir = await mkdtemp(join(tmpdir(), 'any2mcp-adapt-switch-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const lesson = join(dir, 'lesson.json')
    const name = 'double_quantity'
    await writeFile(lesson, JSON.stringify({ version: 1, name, examples: samples }))
    const read = async (folder, file) => JSON.parse(await readFile(join(dir, folder, file), 'utf8'))
    const options = (provider) => ({
      source: ['calculator=' + origin + '/' + provider],
      out: join(dir, provider),
      confirmRead: true,
      confirmSamples: true,
      confirmRun: true,
    })
    const old = options('widget')
    await assert.rejects(previewAdapt(lesson, { ...old, confirmRead: false }), /ADAPT_CONFIRM_READ/)
    assert.equal(requests.length, 0)
    const before = await previewAdapt(lesson, old)
    assert.equal(before.confirmRun, true)
    assert.equal(before.sources[0].provider, 'widget')
    assert.doesNotMatch(JSON.stringify(before), /127\.0\.0\.1|\/widget|Double/)
    await assert.rejects(
      adapt(lesson, { ...old, pin: before.pin, confirmRun: false }),
      /ADAPT_CONFIRM_RUN/,
    )
    const first = await adapt(lesson, { ...old, pin: before.pin })
    assert.equal(first.verification.passed, 3)
    const prior = await read('widget', 'adapt.json')
    const next = { ...options('wizard'), previous: join(old.out, 'adapt.json') }
    const after = await previewAdapt(lesson, next)
    assert.equal(after.previous, prior.checksum)
    assert.equal(after.lessonDigest, before.lessonDigest)
    assert.notEqual(after.pin, before.pin)
    assert.equal(after.changes[0].before, 'widget')
    assert.equal(after.changes[0].after, 'wizard')
    assert.equal(after.changes[0].contentChanged, true)
    assert.equal(after.changes[0].locationChanged, true)
    await assert.rejects(adapt(lesson, { ...next, pin: before.pin }), /ADAPT_PIN/)
    const second = await adapt(lesson, { ...next, pin: after.pin })
    assert.equal(second.verification.passed, 3)
    assert.equal((await read('wizard', 'adapt.json')).previous, prior.checksum)
    assert.deepEqual(await read('widget', 'adapt.json'), prior)
    for (const provider of ['wizard', 'widget']) {
      const config = await read(provider, 'mcp.json')
      await using(config.mcpServers.any2mcp, async ({ client, call }) => {
        assert.deepEqual(
          (await client.listTools()).tools.map((t) => t.name),
          [name],
        )
        requests.length = 0
        assert.deepEqual(await call(name, { quantity: '19' }), { total: '38' })
        assert.deepEqual(
          requests.map((r) => r.path),
          ['/' + provider],
        )
      })
    }
  },
)
