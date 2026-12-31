import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, writeFile, readFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtures } from '../examples/widget/app.mjs'
import { capability, loadTools } from '../dist/capability.js'
import { call, withClient } from '../dist/client.js'
import { runtimeFor } from '../dist/server.js'
import { generate } from '../dist/generate/index.js'
import { refresh } from '../dist/generate/refresh.js'
import { discoverWizard, runWizard } from '../dist/wizard/index.js'
import { wizardContract, maxProbes } from '../dist/wizard/contract.js'
import { search } from '../dist/wizard/search.js'

const item = (value) => ({ input: { word: value }, expected: value.toUpperCase() })
const samples = { training: [item('orchid'), item('birch')], heldOut: [item('clover')] }
const html = `<!doctype html><meta charset="utf-8"><main>
<button type="button">Transform</button></main>
<script>
const screenEl=document.querySelector('main')
screenEl.querySelector('button').onclick=()=>{
  screenEl.innerHTML='<label>Article<input type="text" required maxlength="12"></label><button type="button">Run</button>'
  screenEl.querySelector('button').onclick=()=>{
    const raw=screenEl.querySelector('input').value
    screenEl.innerHTML='<output aria-label="Preview"></output><div role="status" aria-label="Final"></div>'
    screenEl.firstElementChild.textContent=raw==='orchid'?raw.toUpperCase():raw
    screenEl.lastElementChild.textContent=raw.toUpperCase()
  }
}
</script>`
async function site(t) {
  const app = await fixtures()
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-wizard-'))
  t.after(async () => {
    app.close()
    await rm(root, { recursive: true, force: true })
  })
  app.pages['/board'] = html
  const url = app.origin + '/board',
    tools = join(root, 'tools'),
    file = join(root, 'task.json')
  return { app, root, url, tools, file, grants: { allowOrigin: [app.origin], allowWrite: [] } }
}
test(
  'learn-wizard gates all button trials, pins a menu and a text screen and calls from a real MCP client',
  { timeout: 60000 },
  async (t) => {
    const { app, tools, file, url, grants } = await site(t)
    await writeFile(file, JSON.stringify(samples))
    const learn = (...args) =>
      promisify(execFile)(process.execPath, [
        'dist/cli.js',
        'learn-wizard',
        url,
        '--name',
        'convert',
        '--tools',
        tools,
        '--examples',
        file,
        ...args,
      ])
    await assert.rejects(learn(), /confirm-wizard/)
    assert.equal(app.requests.length, 0)
    const report = JSON.parse((await learn('--confirm-wizard')).stdout)
    assert.deepEqual(report.steps, [
      { fields: [], button: 0 },
      { fields: ['word'], button: 0 },
    ])
    assert.deepEqual(report.survivors, [2, 1])
    assert.equal(report.output, 1)
    assert.equal(report.candidates, 2)
    assert.equal(report.probes, 4)
    await assert.rejects(learn('--confirm-wizard'), /already exists/)
    const [tool] = await loadTools(tools)
    assert.equal(tool.evidence.source, 'observed-wizard')
    const c = tool.contract
    assert.doesNotMatch(
      JSON.stringify(tool) + JSON.stringify(report),
      /orchid|birch|clover|Article|innerHTML|Transform|Preview/i,
    )
    for (const patch of [
      { steps: c.steps.slice(1) },
      { steps: [c.steps[1], c.steps[1]] },
      { steps: [{ ...c.steps[0], button: 1 }, c.steps[1]] },
      { steps: [{ ...c.steps[0], selector: 'body' }, c.steps[1]] },
      { terminal: { ...c.terminal, output: 2 } },
      { inputs: [] },
      { probes: 1 },
      { survivors: [2, 2] },
      { survivors: [3, 1] },
    ])
      assert.equal(wizardContract.safeParse({ ...c, ...patch }).success, false)
    assert.equal(
      capability.safeParse({ ...tool, contract: { ...c, terminal: { ...c.terminal, output: 0 } } })
        .success,
      false,
    )
    await assert.rejects(runtimeFor(tools, { ...grants, allowOrigin: [] }), /No tools authorized/)
    await assert.rejects(
      runtimeFor(tools, { ...grants, allowWrite: ['convert'] }),
      /Write permission/,
    )
    assert.equal(app.requests.length, 1)
    await withClient(tools, grants, async (client) => {
      const list = (await client.listTools()).tools
      assert.equal(list[0].annotations.readOnlyHint, true)
      for (const word of ['amber', 'delta']) {
        assert.deepEqual(await call(client, 'convert', { word }), { result: word.toUpperCase() })
      }
      await assert.rejects(call(client, 'convert', { word: 'x', button: '1' }))
      assert.equal(app.requests.length, 3)
      await assert.rejects(call(client, 'convert', { word: 'over-the-limit' }), /WIZARD_INPUT/)
      app.pages['/board'] = html + '<!--revision-->'
      await assert.rejects(call(client, 'convert', { word: 'nova' }), /WIZARD_CHANGED/)
    })
    assert.equal(app.requests.length, 5)
    assert.ok(app.requests.every((r) => r.path === '/board' && !r.cookie && r.method === 'GET'))
  },
)

test('strict examples and canonical location checked before requesting any snapshot', async (t) => {
  const { app, url } = await site(t)
  for (const target of [
    url + '?a',
    url + '#view',
    url + '/bad.ext',
    url.replace('127.0.0.1', 'localhost'),
    url.replace('http:', 'https:'),
    'invalid',
  ]) {
    await assert.rejects(discoverWizard(target, samples), /WIZARD_TARGET/)
  }
  for (const bad of [
    { training: samples.training, heldOut: [] },
    { ...samples, heldOut: [item('birch')] },
    { ...samples, heldOut: [item('🧱'.repeat(129))] },
    { ...samples, heldOut: [{ ...item('plum'), selector: 'label' }] },
    {
      ...samples,
      training: samples.training.map((s) => ({ ...s, input: { token: s.input.word } })),
    },
    { ...samples, training: [item('orchid'), { ...item('birch'), expected: 'ORCHID' }] },
  ])
    await assert.rejects(discoverWizard(url, bad), /WIZARD_EXAMPLES/)
  assert.equal(app.requests.length, 0)
})

test(
  'never pick with the holdout, never import page output or perform a secondary request',
  { timeout: 60000 },
  async (t) => {
    const { app, url } = await site(t)
    const learn = (rows = samples) => discoverWizard(url, rows)
    app.pages['/board'] = html.replace("raw==='orchid'", "raw!=='clover'")
    await assert.rejects(learn(), { message: 'WIZARD_AMBIGUOUS' })
    app.pages['/board'] = html
    await assert.rejects(
      learn({ ...samples, heldOut: [{ ...item('plum'), expected: 'private' }] }),
      { message: 'WIZARD_HOLDOUT_FAILED' },
    )
    await assert.rejects(
      learn({ ...samples, training: [item('orchid'), { ...item('birch'), expected: 'private' }] }),
      { message: 'WIZARD_NO_MATCH' },
    )
    app.pages['/board'] = html.replace('const raw=', "try{fetch('/other')}catch{};const raw=")
    await assert.rejects(learn(), { message: 'WIZARD_DENIED' })
    assert.equal(app.requests.length, 4)
    assert.ok(app.requests.every((r) => r.path === '/board'))
  },
)

test(
  'document equality alone cannot authorize a changed intermediate screen or terminal label',
  { timeout: 50000 },
  async (t) => {
    const { app, url } = await site(t)
    app.pages['/board'] = html.replace(
      'screenEl.firstElementChild.textContent=',
      `if(raw==="pearl")screenEl.lastElementChild.setAttribute("aria-label","Other")
    screenEl.firstElementChild.textContent=`,
    )
    const { origin, path, contract } = await discoverWizard(url, samples)
    const run = (word, c = contract) => runWizard(origin, path, c, { word })
    await assert.rejects(run('pearl'), /WIZARD_RESULT/)
    await assert.rejects(
      run('moss', {
        ...contract,
        steps: [contract.steps[0], { ...contract.steps[1], digest: '0'.repeat(64) }],
      }),
      /WIZARD_CHANGED/,
    )
    await assert.rejects(run(' trailing'), /WIZARD_INPUT/)
    assert.equal(app.requests.length, 3)
  },
)

test('stop on the probe limit even if the first branch seemed correct', async () => {
  const menu = {
    digest: 'a'.repeat(64),
    buttons: 3,
    fields: [{ kind: 'text', choices: [] }],
    displays: [],
  }
  const mid = { ...menu, fields: [] }
  let tried = 0
  await assert.rejects(
    search(menu, { ...samples, keys: ['word'] }, async (steps) => {
      tried++
      if (steps.length === 2 && steps.every((s) => s.button === 0))
        return { ...mid, buttons: 0, displays: ['ORCHID'] }
      return mid
    }),
    /WIZARD_BUDGET/,
  )
  assert.equal(tried, maxProbes)
})

test(
  'inline generation preflights all grants, then refresh requires the same reviewed route and new acceptance tests',
  { timeout: 120000 },
  async (t) => {
    const { app, url, root, file, tools, grants } = await site(t)
    const old = join(root, 'old'),
      out = join(root, 'next')
    const source = { kind: 'wizard', url, name: 'screen', examples: samples }
    const project = {
      version: 1,
      name: 'capitals',
      sources: [source],
      examples: ['iris', 'poppy', 'cactus'].map((name) => ({
        input: { name },
        output: { tag: name.toUpperCase() },
      })),
    }
    await writeFile(file, JSON.stringify(project))
    const policy = { ...grants, confirmSamples: true, confirmWizard: true }
    const build = (grant = {}) => generate(file, tools, old, { ...policy, ...grant })
    await assert.rejects(build({ allowOrigin: [] }), /GENERATE_ORIGIN_REQUIRED/)
    await assert.rejects(
      build({ confirmWizard: false, confirmWidget: true }),
      /GENERATE_CONFIRM_WIZARD/,
    )
    const second = join(root, 'other.json')
    await writeFile(
      second,
      JSON.stringify({ ...project, name: 'second', sources: [{ ...source, examples: {} }] }),
    )
    await assert.rejects(generate([file, second], tools, old, policy), /WIZARD_EXAMPLES/)
    assert.equal(app.requests.length, 0)
    const { pin } = await build()
    const previous = await readFile(join(old, 'tools', 'screen.json'), 'utf8')
    const update = (overrides = {}, dir = out) =>
      refresh(file, old, { ...policy, pin, ...overrides }, dir)
    app.pages['/board'] = html.replace('>Run<', '>Execute<')
    await assert.rejects(update({ confirmWizard: false }), /GENERATE_CONFIRM_WIZARD/)
    await assert.rejects(update(), /REFRESH_INTERFACE_CHANGED/)
    app.pages['/board'] = html.replace(
      'raw.toUpperCase()\n  }',
      "(raw==='cactus'?'wrong':raw.toUpperCase())\n  }",
    )
    assert.notEqual(app.pages['/board'], html)
    await assert.rejects(update(), /REFRESH_|VERIFY|VERIFICATION/)
    assert.ok(!(await readdir(root)).includes('next'))
    app.pages['/board'] = html + '<!-- cosmetic update -->'
    const fresh = await update()
    assert.equal(fresh.status, 'refreshed')
    assert.notEqual(fresh.pin, pin)
    assert.equal(fresh.verification.passed, 3)
    assert.equal(previous, await readFile(join(old, 'tools', 'screen.json'), 'utf8'))
    const consumer = { ...grants, pin: fresh.pin, workflow: [join(out, 'capitals.json')] }
    const reply = await withClient(join(out, 'tools'), consumer, (c) =>
      call(c, 'capitals', { name: 'daisy' }),
    )
    assert.deepEqual(reply, { tag: 'DAISY' })
  },
)

test(
  'four-screen localization uses native currency formatting, hidden panels and a new locale',
  { timeout: 60000 },
  async (t) => {
    const { app, url } = await site(t)
    app.pages['/board'] = `<!doctype html><meta charset="utf-8">
  <section><select aria-label="Region"><option>de-DE</option><option>en-US</option><option>en-GB</option></select><button type="button">Region</button></section>
  <section hidden><label>Amount<input type="number" step="0.01"></label><button type="button">Set amount</button></section>
  <section hidden><select aria-label="Unit"><option>EUR</option><option>USD</option><option>GBP</option></select><button type="button">Confirm currency</button></section>
  <section hidden><label>Decimals<input type="number" min="0" max="3"></label><button type="button">Format</button></section>
  <section hidden><output aria-label="Local amount"></output></section>
  <script>
  const controls = document.querySelectorAll('section')
  document.querySelectorAll('button').forEach((b,i)=>b.onclick=()=>{
    if(i===3){
      const [region, currency]=document.querySelectorAll('select')
      const [value, digits]=document.querySelectorAll('input')
      const n = digits.valueAsNumber
      const fmt = new Intl.NumberFormat(region.value,{style:'currency',currency:currency.value,maximumFractionDigits:n,minimumFractionDigits:n})
      document.querySelector('output').textContent=fmt.format(value.valueAsNumber)
    }
    controls[i].hidden=true
    controls[i+1].hidden=false
  })
  </script>`
    const row = (locale, currency, places, amount, expected) => ({
      input: { currency, amount, locale, places },
      expected,
    })
    const cases = {
      training: [
        row('de-DE', 'EUR', '2', '1325', '1.325,00\u00a0€'),
        row('en-US', 'USD', '0', '65.17', '$65'),
      ],
      heldOut: [row('en-US', 'EUR', '1', '6.76', '€6.8')],
    }
    const { origin, path, contract } = await discoverWizard(url, cases)
    assert.deepEqual(
      contract.steps.flatMap((s) => s.fields),
      ['locale', 'amount', 'currency', 'places'],
    )
    const next = { currency: 'GBP', locale: 'en-GB', places: '3', amount: '4621.86' }
    assert.deepEqual(await runWizard(origin, path, contract, next), { result: '£4,621.860' })
    await assert.rejects(
      runWizard(origin, path, contract, { ...next, locale: 'en-CA' }),
      /WIZARD_INPUT/,
    )
    assert.equal(app.requests.length, 3)
  },
)
