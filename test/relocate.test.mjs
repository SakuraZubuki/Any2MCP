import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { capability, learned, saveTool } from '../dist/capability.js'
import { withClient } from '../dist/client.js'
import { showHeadless } from '../dist/show/index.js'
import { relocateWidget } from '../dist/show/relocate.js'
import { runWidget, widgetContract } from '../dist/widget/index.js'
import { verifySuite } from '../dist/verification/index.js'
import { fixture } from '../examples/show/app.mjs'
import { demonstrate } from '../examples/show/demo.mjs'

async function setup(t) {
  const app = await fixture()
  t.after(app.close)
  const original = app.page.html
  const old = learned({ name: 'available', ...(await showHeadless(app.url, demonstrate)) })
  assert.ok(old.contract.recorded)
  return { app, old, original }
}

// The owner has moved the controls and changed their implementation order.
// Only the selected button may ever be used, including during later review.
function reorder(page) {
  return page
    .replace('库存盘点', '盘点工具（新版）')
    .replace(/(<label>.*<\/label>)(\s+)(<label>.*<\/label>)/, '$3$2$1')
    .replace(/(<button .*<\/button>)(\s+)(<button .*<\/button>)/, '$3$2$1')
    .replace(/(<output>.*<\/output>)(\s+)(<output>.*<\/output>)/, '$3$2$1')
    .replace('[stock, held]', '[held, stock]')
    .replace('[sum, difference]', '[difference, sum]')
    .replace('[total, available]', '[available, total]')
    .replace('sum.onclick = () => {', "sum.onclick = () => {throw new Error('wrong button');")
}
const call = (tool) =>
  runWidget(tool.origin, tool.path, tool.contract, { field1: '63', field2: '14' })
const readOnly = (r) => r.path === '/stock' && r.method === 'GET' && !r.cookie

test(
  'the original target is read exactly once, all three groups move together, real MCP verifies the original public contract',
  { timeout: 60000 },
  async (t) => {
    const { app, old, original } = await setup(t)
    const before = structuredClone(old)
    const next = reorder(original)
    app.page.html = next
    await assert.rejects(call(old), /WIDGET_CHANGED/)
    const count = app.requests.length
    const moved = await relocateWidget(old)
    assert.equal(app.requests.length, count + 1)
    assert.deepEqual(old, before)
    assert.ok(capability.safeParse(moved).success)
    assert.deepEqual(moved.contract.route, { fields: [1, 0], button: 0, output: 0 })
    assert.equal(moved.contract.documentDigest, createHash('sha256').update(next).digest('hex'))
    assert.notEqual(moved.contract.layoutDigest, old.contract.layoutDigest)
    assert.notEqual(moved.evidence.fingerprint, old.evidence.fingerprint)
    assert.deepEqual(moved.contract.inputs, old.contract.inputs)
    assert.deepEqual(moved.contract.outputs, old.contract.outputs)
    for (const group of ['fields', 'buttons', 'displays']) {
      const ids = moved.contract.recorded[group]
      assert.ok(ids.every((v) => /^[a-f0-9]{64}$/.test(v)))
      assert.deepEqual(ids, [...old.contract.recorded[group]].reverse())
    }
    assert.doesNotMatch(
      JSON.stringify([before, moved]),
      /库存数量|已预留|合计|可用数量|onclick|wrong button|件|"37"|"91"|"58"/,
    )
    const dir = await mkdtemp(join(tmpdir(), 'any2mcp-relocate-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    await saveTool(dir, moved)
    const cases = [
      ['63', '14', '49 件'],
      ['235', '17', '218 件'],
      ['40', '3', '37 件'],
    ].map(([field1, field2, result], i) => ({
      tool: 'available',
      name: 'case' + i,
      input: { field1, field2 },
      expected: { result },
    }))
    await withClient(
      dir,
      { allowOrigin: [app.origin], allowWrite: [], only: ['available'] },
      async (c) => {
        assert.equal((await verifySuite(c, { version: 1, cases })).summary.passed, 3)
      },
    )
    assert.equal(app.requests.length, count + 4)
    app.page.html = original
    await assert.rejects(call(moved), /WIDGET_CHANGED/)
    const restored = await relocateWidget(moved)
    assert.deepEqual(restored.contract, old.contract)
    assert.equal(restored.evidence.fingerprint, old.evidence.fingerprint)
    assert.ok(app.requests.every(readOnly))
  },
)

test(
  'relocation makes no edits or clicks, even on the selected route, and cannot prove a formula correct',
  { timeout: 45000 },
  async (t) => {
    const { app, old, original } = await setup(t)
    app.page.html = reorder(original).replace(
      '<script>',
      `<script>
    for (const type of ['click','input','change']) {
      addEventListener(type, () => {throw new Error('unexpected interaction')}, true)
    }`,
    )
    const inert = await relocateWidget(old)
    assert.deepEqual(inert.contract.route, { fields: [1, 0], button: 0, output: 0 })
    await assert.rejects(call(inert), /WIDGET_DENIED/)
    app.page.html = reorder(original).replace(
      'Number(stock.value) - Number(held.value)',
      'Number(stock.value) + Number(held.value)',
    )
    const different = await relocateWidget(old)
    assert.notEqual((await call(different)).result, '49 件')
    assert.ok(app.requests.every(readOnly))
  },
)

test(
  'reject altered, repeated or missing labels, numeric changes, sensitive controls and attempted network activity',
  { timeout: 60000 },
  async (t) => {
    const { app, old, original } = await setup(t)
    const next = reorder(original)
    const changed = /SHOW_IDENTITY_CHANGED/,
      missing = /SHOW_IDENTITY_MISSING/,
      unsafe = /SHOW_SURFACE/
    const cases = [
      [next.replace('已预留', '库存数量'), missing],
      [next.replace('已预留', '已分配'), changed],
      [next.replace('已预留', ''), missing],
      [next.replace('计算可用数量', '重新计算'), changed],
      [next.replace('计算总量', '计算可用数量'), missing],
      [next.replace('<main>', '<main><button type="button">辅助</button>'), changed],
      [next.replace('合计', '可用数量'), missing],
      [next.replace('合计', '汇总'), changed],
      [next.replace('合计', ''), missing],
      [next.replace('min="0"', 'min="-1"'), changed],
      [next.replace('max="9999"', 'max="99"'), changed],
      [next.replace('step="1"', 'step="2"'), changed],
      [next.replace(' required', ''), changed],
      [next.replace('<input', '<input aria-label="备用数量"'), changed],
      [next.replace('<input', '<input name="password"'), unsafe],
      [next.replace('<input', '<input value="53"'), unsafe],
      [next.replace('type="number"', 'type="text"'), unsafe],
      [next.replace('<output>', '<output hidden>'), unsafe],
      [
        next.replace('<script>', "<script>try{ fetch('/unexpected') }catch{}"),
        /SHOW_RELOCATION_FAILED/,
      ],
    ]
    const count = app.requests.length
    for (const [body, code] of cases) {
      app.page.html = body
      await assert.rejects(relocateWidget(old), code)
    }
    assert.equal(app.requests.length, count + cases.length)
    assert.ok(app.requests.every(readOnly))
  },
)

test(
  'legacy manifests still replay but cannot be upgraded by guessing or copied to another target',
  { timeout: 45000 },
  async (t) => {
    const { app, old, original } = await setup(t)
    const { recorded, ...legacy } = old.contract
    const plain = learned({ ...old, contract: legacy })
    assert.equal(Object.hasOwn(plain.contract, 'recorded'), false)
    assert.deepEqual(await call(plain), { result: '49 件' })
    await assert.rejects(relocateWidget(old), /SHOW_UNCHANGED/)
    const reads = app.requests.length
    await assert.rejects(relocateWidget(plain), /SHOW_NOT_RECORDED/)
    await assert.rejects(
      relocateWidget(learned({ ...old, path: '/different' })),
      /SHOW_NOT_RECORDED/,
    )
    await assert.rejects(relocateWidget({ ...old, name: 'renamed' }), /SHOW_INVALID_REVISION/)
    for (const patch of [
      { route: { ...old.contract.route, button: 0 } },
      { documentDigest: '0'.repeat(64) },
      { layoutDigest: '1'.repeat(64) },
      { inputs: [{ ...old.contract.inputs[0], name: 'field0' }, old.contract.inputs[1]] },
      { recorded: { ...recorded, fields: [...recorded.fields].reverse() } },
      { recorded: { ...recorded, buttons: [recorded.buttons[0], recorded.buttons[0]] } },
      { recorded: { ...recorded, binding: 'a'.repeat(64) } },
      { recorded: { ...recorded, selector: 'button' } },
    ])
      assert.equal(widgetContract.safeParse({ ...old.contract, ...patch }).success, false)
    assert.equal(app.requests.length, reads)
    app.page.html = original.replace('合计', '可用数量')
    const ambiguous = learned({ name: 'plain', ...(await showHeadless(app.url, demonstrate)) })
    assert.equal(ambiguous.contract.recorded, undefined)
    await assert.rejects(relocateWidget(ambiguous), /SHOW_NOT_RECORDED/)
  },
)
