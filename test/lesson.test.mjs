import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { readFile, mkdtemp, writeFile, rm, realpath, access } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { learn } from '../dist/generate/index.js'
import { compileLesson } from '../dist/generate/lesson.js'
import { refresh } from '../dist/generate/refresh.js'
import { learnTableExamples } from '../dist/table/index.js'
import { catalogue, document, candidates, samples } from '../examples/spec-examples/catalogue.mjs'
import { fixture } from '../examples/table-examples/app.mjs'
import { commands, using } from '../examples/walkthrough/support.mjs'
const digest = (text) => createHash('sha256').update(text).digest('hex')
async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'observation-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const p = (file) => join(root, file)
  const file = p('lesson.json'),
    dst = p('out'),
    tools = p('empty')
  const save = (data) => writeFile(file, JSON.stringify(data))
  const grants = { confirmSamples: true, allowWrite: [], allowOrigin: [] }
  return { ...commands(root), root, file, dst, tools, p, save, grants }
}
const input = await readFile('examples/labels/editor.json', 'utf8')
const label = JSON.parse(input)
const stock = resolve('examples/labels/stock.csv')
const dataset = { kind: 'dataset' }
const exampleRows = [...samples, { input: { key: 'J64' }, output: { item: '深海', hall: 'H-40' } }]
const single = { version: 1, name: 'fetch_art', routes: [[dataset]], examples: exampleRows }

test('compile observations without giving the final task answer to any learner or including sample values in previews', async (t) => {
  const { projects, preview } = compileLesson(label)
  const [lookup, editor] = projects[0].sources
  assert.deepEqual(lookup.examples[0], {
    input: { key: 'A10' },
    output: { observed: 'stockCount' },
  })
  assert.deepEqual(editor.examples[2], { input: 'parcelWeight', output: 'PARCEL_WEIGHT' })
  assert.deepEqual(editor.from, ['step_1_dataset.observed'])
  assert.equal(editor.maxSteps, 2)
  assert.doesNotMatch(JSON.stringify(projects[0].sources), /billing|BILLING|D40/)
  assert.equal(preview.observations.taskHoldout, 1)
  assert.doesNotMatch(JSON.stringify(preview), /stockCount|BOX_WIDTH|sku":|A10|B20|C30|D40/)
  const { run, save } = await setup(t)
  await save(label)
  assert.deepEqual(await run('preview-lesson', 'lesson.json'), preview)
})

test('reject unbound columns, malformed boundaries, duplicate routes, executable paths and writes', () => {
  for (const patch of [
    { examples: label.examples.slice(0, 3) },
    { examples: label.examples.map((e, i) => (i === 3 ? { ...e, via: ['x'] } : e)) },
    {
      examples: label.examples.map((e, i) => (i === 0 ? { input: e.input, output: e.output } : e)),
    },
    { routes: [...label.routes, ...label.routes] },
    { routes: [...label.routes, [dataset]] },
    { routes: [[{ ...dataset, file: stock }, { kind: 'vim' }]] },
    { routes: [[{ kind: 'filter', executable: 'x' }, { kind: 'vim' }]] },
    { routes: [[dataset, { kind: 'editor', maxSteps: 3 }]] },
    { routes: [[{ kind: 'widget' }, { kind: 'form' }]] },
    { examples: label.examples.map((e) => ({ ...e, input: { ...e.input, b: '1' } })) },
    { examples: label.examples.map((e) => ({ ...e, output: { ...e.output, another: 'b' } })) },
    { name: 'step_1_dataset' },
  ])
    assert.throws(() => compileLesson({ ...label, ...patch }), /LESSON_|GENERATE_/)
})

test('preflight validates every grant before the first GET. A project cannot pick another file or make a write', async (t) => {
  const app = await catalogue()
  t.after(app.close)
  const { save, file, dst, tools, grants } = await setup(t)
  const web = { kind: 'spec', origin: app.origin, candidates, document }
  const ok = { ...grants, confirmRead: true, allowOperation: candidates, allowOrigin: [app.origin] }
  for (const [second, patch, code] of [
    [dataset, {}, /DATASET_REQUIRED/],
    [{ kind: 'table', url: app.origin + '/a' }, { confirmRead: false }, /CONFIRM_READ/],
    [dataset, { allowOperation: candidates.slice(0, 1) }, /OPERATION_REQUIRED/],
    [dataset, { allowOrigin: [] }, /ORIGIN_REQUIRED/],
    [dataset, { allowWrite: ['x'] }, /READ_ONLY/],
    [dataset, { confirmSamples: false }, /READ_ONLY/],
    [
      dataset,
      { allowDataset: [stock, resolve('examples/dataset-examples/catalog.csv')] },
      /DATASET_REQUIRED/,
    ],
    [{ kind: 'filter' }, {}, /FILTER_REQUIRED/],
    [{ kind: 'vim' }, {}, /VIM_REQUIRED/],
    [{ kind: 'editor' }, {}, /EDITOR_REQUIRED/],
  ]) {
    const examples = exampleRows.map(({ input, output }) => ({
      input,
      output: { item: output.item },
    }))
    await save({ ...single, routes: [[web], [second]], examples })
    await assert.rejects(learn(file, tools, dst, { ...ok, ...patch }), code)
    assert.deepEqual(app.requests, [])
    await assert.rejects(access(dst))
  }
})

test('disjoint stages learn from an entire task with one public argument, then independently rotate a projected snapshot', async (t) => {
  const { p, save, file, tools, grants, dst, read } = await setup(t)
  const before = 'id,name,sku\n11,AB1,S47\n22,AB2,S17\n33,AB3,S55\n44,AB4,S13\n55,AB5,S29\n'
  const after =
    'sku,name,id\nS47,AB1,11\nS17,AB2,22\nS55,AB3,33\nS13,AB4,44\nS29,AB5,55\nS49,AB6,66\n'
  const bins =
    'zone,title,tag\nEast,Sun,AB1\nNorth,Moon,AB2\nWest,Cloud,AB3\nSouth,Wind,AB4\nEast,Star,AB5\nWest,Snow,AB6\n'
  await writeFile(p('items.csv'), before)
  await writeFile(p('more.csv'), after)
  await writeFile(p('tags.csv'), bins)
  const project = {
    ...single,
    name: 'find_title',
    routes: [
      [
        { ...dataset, snapshot: digest(before) },
        { ...dataset, snapshot: digest(bins) },
      ],
    ],
    examples: ['S47', 'S17', 'S55', 'S13'].map((sku, i) => ({
      input: { part: sku },
      ...(i === 3 ? {} : { via: ['AB' + (i + 1)] }),
      output: { title: ['Sun', 'Moon', 'Cloud', 'Wind'][i] },
    })),
  }
  await save(project)
  const allowed = { ...grants, allowDataset: [p('items.csv'), p('tags.csv')] }
  const report = await learn(file, tools, dst, allowed)
  assert.deepEqual(
    report.observations.map((s) => s.keyColumn),
    [3, 3],
  )
  assert.deepEqual(
    report.observations.map((s) => s.fields[0].column),
    [2, 2],
  )
  assert.equal(report.verification.passed, 4)
  assert.doesNotMatch(JSON.stringify(report), /Sun|Moon|S47|AB1|S13|Wind/)
  async function check(folder, part, title) {
    const cfg = (await read(folder + '/mcp.json')).mcpServers.any2mcp
    await using(cfg, async ({ client, call }) => {
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        ['find_title'],
      )
      assert.deepEqual(await call('find_title', { part }), { title })
    })
  }
  await check('out', 'S29', 'Star')
  const swap = {
    ...allowed,
    lesson: true,
    pin: report.pin,
    allowDataset: [...allowed.allowDataset, p('more.csv')],
    replaceDataset: [digest(before) + '=' + digest(after)],
  }
  await assert.rejects(refresh(file, dst, swap, p('rotated')), /SNAPSHOT_COLUMNS/)
  await refresh(file, dst, { ...swap, allowColumnReorder: true }, p('rotated'))
  await check('rotated', 'S49', 'Snow')
  await check('out', 'S29', 'Star')
  const newer = await read('rotated/report.json')
  assert.equal(newer.observations[0].keyColumn, 1)
  assert.notEqual(newer.pin, report.pin)
  project.routes[0][0].snapshot = digest(after)
  await save(project)
  assert.equal(
    (
      await refresh(file, p('rotated'), {
        ...grants,
        pin: newer.pin,
        lesson: true,
        allowDataset: [p('more.csv'), p('tags.csv')],
      })
    ).status,
    'healthy',
  )
})

test('a wrong end-to-end holdout prevents publication after a successful lookup and a successful source holdout', async (t) => {
  const { save, file, dst, tools, grants } = await setup(t)
  const task = {
    ...single,
    examples: label.examples.map(({ input, via }) => ({
      input,
      output: { field: via?.[0] ?? 'wrong' },
    })),
  }
  await save(task)
  await assert.rejects(
    learn(file, tools, dst, { ...grants, allowDataset: [stock] }),
    /GENERATE_HOLDOUT_FAILED/,
  )
  await assert.rejects(access(dst))
})

test('a single lesson infers an API operation, key and fields plus a new file route, verifies agreement and stops on divergence', async (t) => {
  const app = await catalogue()
  t.after(app.close)
  const { save, p, read, run } = await setup(t)
  const csv =
    'record,exhibit,room\n' +
    exampleRows
      .map(({ input, output }) => [output.item, input.key, output.hall].join(','))
      .join('\n')
  await writeFile(p('list.csv'), csv)
  const spec = { kind: 'spec', origin: app.origin, candidates, document }
  await save({ ...single, routes: [[spec], [dataset]] })
  const flags = [
    '--allow-origin',
    app.origin,
    '--allow-dataset',
    'list.csv',
    '--confirm-read',
    '--confirm-samples',
    ...candidates.flatMap((c) => ['--allow-operation', c]),
  ]
  const report = await run('learn', 'lesson.json', ...flags, '--out', 'out')
  assert.equal(report.agreement.name, 'fetch_art')
  assert.equal(report.agreement.verification.passed, 4)
  assert.equal(report.tasks[0].observations[0].operation, 'museum_inventory')
  assert.deepEqual(report.tasks[1].observations[0].fields, [
    { alias: 'item', column: 1 },
    { alias: 'hall', column: 3 },
  ])
  assert.doesNotMatch(JSON.stringify(report), /X17|J64|湖畔|深海/)
  const config = (await read('out/agreement.json')).mcpServers.any2mcp_agreement
  await using(config, async ({ call, request }) => {
    assert.deepEqual(await call('fetch_art', { key: 'J64' }), exampleRows.at(-1).output)
    app.museum[0].title = 'test divergence'
    const r = await request('fetch_art', { key: 'Z12' })
    assert.equal(r.isError, true)
    assert.deepEqual(r.content, [{ type: 'text', text: 'AGREEMENT_MISMATCH' }])
  })
  assert.ok(app.requests.every((r) => ['/museum', '/reserve'].includes(r.url)))
})

test('a third training row can resolve competing visible tables while the last row stays independent', async (t) => {
  const app = await fixture()
  t.after(app.close)
  const rows = JSON.parse(await readFile('examples/table-examples/samples.json'))
  const next = { input: { key: 'D40' }, output: { price: '80', zone: 'East' } }
  app.page.html = app.page.html.replace('>75<', '>63<')
  await assert.rejects(learnTableExamples(app.url, rows), /TABLE_AMBIGUOUS/)
  const sample = await learnTableExamples(app.url, [...rows, next])
  assert.equal(sample.contract.projection.training, 3)
  assert.equal(sample.contract.projection.heldOut, 1)
  await assert.rejects(
    learnTableExamples(app.url, [...rows, { ...next, output: { ...next.output, price: '0' } }]),
    /HOLDOUT_FAILED/,
  )
})

test('a trusted CLI help profile can be the only stage and exercise unseen text without exposing executable choices', async (t) => {
  const { file, dst, tools, save, grants, read } = await setup(t)
  const pairs = JSON.parse(await readFile('examples/filter/indent.json'))
  pairs.push({
    input: '{"area":[{"bin":6}]}',
    output: JSON.stringify({ area: [{ bin: 6 }] }, null, 4) + '\n',
  })
  const task = {
    version: 1,
    name: 'lay_out',
    routes: [[{ kind: 'filter' }]],
    examples: pairs.map(({ input, output }) => ({
      input: { document: input },
      output: { pretty: output },
    })),
  }
  await save(task)
  const r = await learn(file, tools, dst, {
    ...grants,
    allowFilter: [resolve('examples/filter/prettier.json')],
  })
  assert.equal(r.observations[0].training, 2)
  assert.equal(r.observations[0].candidates, 4)
  assert.doesNotMatch(JSON.stringify(r), /node_modules|上海|labels|executable/)
  await using((await read('out/mcp.json')).mcpServers.any2mcp, async ({ call }) => {
    const value = { price: 6, tags: ['fragile', 'box'] }
    const response = await call('lay_out', { document: JSON.stringify(value) })
    assert.equal(response.pretty, JSON.stringify(value, null, 4) + '\n')
  })
})
