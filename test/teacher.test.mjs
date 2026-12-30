import assert from 'node:assert/strict'
import test from 'node:test'
import { copyFile, mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { teacher, teacherConfig } from '../dist/trace/index.js'
import { learned, saveTool } from '../dist/capability.js'
import { learnDataset } from '../dist/dataset/index.js'
import { using } from '../examples/walkthrough/support.mjs'
import { teachShipping } from '../examples/teacher/demo.mjs'

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-teacher-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
async function setup(t) {
  const root = await temporary(t)
  const data = join(root, 'catalog.csv'),
    tools = join(root, 'tools'),
    home = join(root, 'lessons')
  await copyFile(new URL('../examples/challenge/prices.csv', import.meta.url), data)
  const spec = await learnDataset(data, 'prices')
  const target = learned({ ...spec, origin: 'file:dataset', path: '/prices' })
  await saveTool(tools, target)
  const base = { allowDataset: [data], allowWrite: [], allowOrigin: [], confirmSamples: true }
  const config = (await teacherConfig(tools, home, base)).mcpServers.any2mcp_teacher
  return { home, tools, data, base, config }
}
const problem = async (request, method, args, code) => {
  const r = await request('a2m_' + method, args)
  assert.equal(r.isError, true)
  assert.deepEqual(r.content, [{ type: 'text', text: code }])
  assert.equal(r.structuredContent, undefined)
  return r._meta
}
const row = async (call, sku) => {
  await call('a2m_begin', { input: { sku } })
  const { output } = await call('a2m_step', { tool: 'prices', input: { key: sku } })
  return call('a2m_finish', { output: { product: output.value_1, price: output.value_4 } })
}
test('published work separates the consumer from the teacher and unused providers across twelve fresh orders', async (t) => {
  const result = await teachShipping(join(await temporary(t), 'work'))
  assert.equal(result.newOrders, 12)
  assert.equal(result.recording.evidence.bindings.length, 5)
})
test('a third recorded observation separates three identical columns, and a new SDK process can independently reuse the verified graph', async (t) => {
  const { config, home } = await setup(t)
  const name = 'web_quote'
  const holdout = { input: { sku: 'CL-03' }, output: { product: 'Clay', price: '24' } }
  const task = await using(config, async ({ client, call, request }) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      [
        'a2m_catalog',
        'a2m_begin',
        'a2m_step',
        'a2m_finish',
        'a2m_discard',
        'a2m_preview',
        'a2m_publish',
        'a2m_run',
        'a2m_check',
      ],
    )
    await row(call, 'AZ-01')
    await row(call, 'BK-02')
    const meta = await problem(request, 'preview', {}, 'TRACE_AMBIGUOUS')
    assert.deepEqual(meta['any2mcp.dev/ambiguity'], {
      target: 'output.price',
      candidates: ['step1.value_2', 'step1.value_3', 'step1.value_4'],
    })
    await problem(request, 'publish', { name, holdout }, 'TRACE_PREVIEW_REQUIRED')
    await row(call, 'FP-06')
    const preview = await call('a2m_preview', {})
    assert.deepEqual(preview.workflow.outputs, { product: 'step1.value_1', price: 'step1.value_4' })
    await problem(
      request,
      'publish',
      { name, holdout: { ...holdout, input: { sku: 'BK-02' } } },
      'GENERATE_DUPLICATE_INPUT',
    )
    await problem(
      request,
      'publish',
      { name, holdout: { ...holdout, output: { product: 'Clay', price: '30' } } },
      'GENERATE_HOLDOUT_FAILED',
    )
    assert.deepEqual(await readdir(home), [])
    await mkdir(join(home, 'already'))
    await problem(request, 'publish', { name: 'already', holdout }, 'GENERATE_DESTINATION_EXISTS')
    const task = await call('a2m_publish', { name, holdout })
    assert.equal(task.verification.passed, 4)
    assert.equal(task.mode, 'workflow')
    await problem(request, 'preview', {}, 'TRACE_NEED_EXAMPLES')
    return task
  })
  for (const path of ['tools/prices.json', 'web_quote.json', 'report.json', 'mcp.json']) {
    assert.doesNotMatch(
      await readFile(join(home, name, path), 'utf8'),
      /AZ-01|CL-03|FP-06|Atlas|Fountain pen|Clay|Sketchbook/,
    )
  }
  await writeFile(join(home, name, 'mcp.json'), '{}')
  await using(config, async ({ call, request }) => {
    const input = { sku: 'GL-07' }
    const fresh = await call('a2m_run', { name, input, pin: task.pin })
    assert.deepEqual(fresh.output, { price: '41', product: 'Glaze' })
    const checked = await call('a2m_check', {
      name,
      pin: task.pin,
      examples: [holdout, { input, output: { product: 'Glaze', price: '46' } }],
    })
    assert.equal(checked.verification.summary.passed, 1)
    assert.equal(checked.verification.summary.failed, 1)
    assert.deepEqual(checked.verification.cases.at(-1).fields, ['price'])
    assert.doesNotMatch(JSON.stringify(checked), /Glaze|46|GL-07/)
    await problem(request, 'run', { name, input, pin: 'f'.repeat(64) }, 'TRACE_REVISION_CHANGED')
  })
})
test('requires explicit samples, read-only exact grants and a pinned, separate workspace', async (t) => {
  const { tools, home, base, config } = await setup(t)
  assert.equal(config.args[1], 'teacher')
  for (const options of [
    { allowWrite: ['prices'] },
    { confirmSamples: false },
    { writeJournal: home },
    { team: 'anything' },
  ]) {
    await assert.rejects(teacherConfig(tools, home, { ...base, ...options }), /READ_ONLY_BASE/)
  }
  await assert.rejects(teacher(tools, home, base), /REQUIRES_PIN/)
  await assert.rejects(teacherConfig(tools, tools, base), /STUDIO_WORKSPACE/)
  await assert.rejects(teacherConfig(tools, home, { ...base, only: ['unlisted'] }))
  await assert.rejects(
    teacherConfig(tools, home, { ...base, pin: '0'.repeat(64) }),
    /REVISION_CHANGED/,
  )
})
test('reject fabricated step outputs, arbitrary constants, unobserved answers, stale files and clients sharing a draft', async (t) => {
  const { config, data, home } = await setup(t)
  await using(config, async ({ call, request }) => {
    const step = { tool: 'prices', input: { key: 'AZ-01' } }
    await problem(request, 'step', step, 'TRACE_INACTIVE')
    await problem(request, 'begin', { input: { token: 'test' } }, 'TRACE_INPUT')
    await call('a2m_begin', { input: { id: 'AZ-01' } })
    await problem(request, 'begin', { input: { id: 'BK-02' } }, 'TRACE_ACTIVE')
    await problem(request, 'step', { ...step, output: {} }, 'TRACE_INPUT')
    await problem(request, 'step', { ...step, tool: 'other' }, 'TRACE_SCOPE')
    await problem(
      request,
      'step',
      { ...step, input: { key: 'BK-02' } },
      'TRACE_UNOBSERVED_ARGUMENT',
    )
    const pending = request('a2m_step', step)
    const collision = request('a2m_step', step)
    const attempts = await Promise.all([pending, collision])
    assert.equal(attempts.filter((r) => r.isError && r.content[0].text === 'TRACE_BUSY').length, 1)
    assert.equal(attempts.filter((r) => r.structuredContent?.step === 1).length, 1)
    await problem(
      request,
      'finish',
      { output: { item: 'not observed' } },
      'TRACE_UNOBSERVED_RESULT',
    )
    await using(config, async ({ request }) =>
      problem(request, 'finish', { output: { item: 'Atlas' } }, 'TRACE_INACTIVE'),
    )
    assert.deepEqual(await call('a2m_finish', { output: { item: 'Atlas' } }), { recorded: 1 })
    await problem(request, 'begin', { input: { id: 'AZ-01' } }, 'TRACE_DUPLICATE_INPUT')
    await call('a2m_begin', { input: { id: 'BK-02' } })
    await problem(request, 'step', { ...step, tool: 'other' }, 'TRACE_SEQUENCE')
    assert.deepEqual(await call('a2m_discard', {}), { recorded: 1 })
    await writeFile(data, 'id,item\nXX,nothing\n')
    await problem(request, 'catalog', {}, 'TRACE_UNAVAILABLE')
    assert.deepEqual(await call('a2m_discard', { all: true }), { recorded: 0 })
    assert.deepEqual(await readdir(home), [])
  })
})
