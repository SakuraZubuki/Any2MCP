import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, lstat, symlink, copyFile, readFile, writeFile } from 'node:fs/promises'
import { capability, learned, saveTool, loadTools } from '../dist/capability.js'
import { commands } from '../examples/walkthrough/support.mjs'
import { staffing, seating } from '../examples/sheet/templates.mjs'
import { writeTemplate } from '../examples/sheet/workbook.mjs'
import {
  loadSheetSources,
  inspectSheet,
  learnSheet,
  runSheet,
  compareSheet,
} from '../dist/sheet/index.js'
import { program, original, calculate, checkedSheet, sheetBatch } from '../dist/sheet/grid.js'
import { parseFormula, evaluate, operand, result } from '../dist/sheet/formula.js'
import { examples, fitting, infer, challenge } from '../dist/sheet/infer.js'
import { snapshot } from '../dist/calc/host.js'
import { runtimeFor } from '../dist/server.js'
import { resolveGrants } from '../dist/grants.js'
import { withClient, call } from '../dist/client.js'
import { inputDomain, outputDomain } from '../dist/generate/domains.js'

const native = {
  skip: process.env.ANY2MCP_SHEET_TEST !== '1' && 'requires approved macOS LibreOffice Calc',
}
const example = (n, answer) => ({
  input: { rooms: String(n) },
  output: { proctors: String(answer) },
})
const lessons = [example(2, 5), example(3, 7), example(4, 10), example(7, 16)]
const ambiguous = [lessons[0], lessons[1], lessons[3]]
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-sheet-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const file = join(dir, 'staff.xlsx'),
    tools = join(dir, 'tools')
  await staffing(file)
  const preview = await inspectSheet(file)
  const pin = preview.sourceDigest
  const policy = {
    allowOrigin: [],
    allowWrite: [],
    allowSheet: [file],
    allowSheetTool: ['staff_count'],
  }
  return { dir, file, tools, pin, preview, policy }
}
const f = (formula) => ({ formula })
const grid = (...rows) => ({
  headers: rows[0].map((v, i) => 'field' + i),
  rows: rows.map((r) => ({
    cells: r.map((x) => (typeof x === 'number' ? { value: String(x) } : x)),
  })),
})
function calc(s) {
  return evaluate(parseFormula(s, 2, 6).expr, (i) => [7n, -3n, 4n, 0n, 5n, 100n][i])
}
test('closed arithmetic grammar, rounding ties and row-local ranges have integer semantics', () => {
  for (const [s, v] of [
    ['2+3*4', 14],
    ['(2+3)*4', 20],
    ['A2 - - B2', 4],
    ['$A2*$C2', 28],
    ['ABS(B2)', 3],
    ['sUm(A2:C2,MAX(E2, C2))', 13],
    ['MIN(A2:B2,9)', -3],
    ['IF(B2<=A2,2,1/0)', 2],
    ['IF(E2<>5,8,5)', 5],
    ['IF(A2>=C2,1,2)', 1],
    ['IF(A2=7,B2,C2)', -3],
    ['ROUND(-7/2,0)', -4],
    ['ROUND(7/(-2),0)', -4],
    ['ROUNDUP(-7/3,0)', -3],
    ['ROUNDDOWN(B2/2,0)', -1],
    ['ROUNDUP(-8/4,0)', -2],
    ['ROUND(1/3,0)', 0],
    ['999999*999999', 999998000001],
  ])
    assert.equal(calc(s), BigInt(v), s)
  for (const s of [
    '1/0',
    '7/3',
    '999999*999999*10',
    'A2+$B$2',
    'A1',
    'A3',
    'A02',
    'Z2',
    'Sheet2!A2',
    'A2&1',
    'A2>B2',
    'ROUND(2,1)',
    'IF(A2,1,0)',
    'MIN()',
    '(1+2',
    'SUM(C2:A2)',
    '1.2',
    'NOW()',
    'AVERAGE(A2:B2)',
    'A2,B2',
    '001',
    '"1"',
    '1e2',
    '=<x>',
    '1 + '.repeat(54) + '1',
  ])
    assert.throws(() => calc(s), /SHEET_/, s)
})
test('dependencies support forward references and both branches, reject cycles or changed formulas on another row', () => {
  const g = grid([f('IF(B2>1,C2,1)'), 2, f('D2*5'), 3], [f('IF(B3>1,C3,1)'), 0, f('D3*5'), 4])
  const p = program(g)
  assert.deepEqual(p.columns[0].leaves, [1, 3])
  assert.deepEqual(
    original(p, g).rows.map((r) => r.values),
    [
      ['15', '2', '15', '3'],
      ['1', '0', '20', '4'],
    ],
  )
  for (const t of [
    grid([1, f('B2')]),
    grid([0, f('IF(A2=0,0,C2)'), f('A2+B2')]),
    grid([1, 2]),
    grid([1, f('A2+1')], [2, f('A3+2')]),
    grid([1, f('A2')], [2, 3]),
  ])
    assert.throws(() => program(t), /SHEET_/)
})
test('a projection materializes only dependencies, and Calc must return every cell in the same row and order', () => {
  const p = program(grid([8, 9, f('A2*B2'), 12, f('D2+300')]))
  const row = calculate(
    p,
    new Map([
      [0, '3'],
      [1, '4'],
    ]),
    [2],
  )
  assert.deepEqual(row.values, ['3', '4', '12', '0', '0'])
  const xml = sheetBatch([row, row])
  assert.match(xml, /\[\.A2\]\*\[\.B2\]/)
  assert.doesNotMatch(xml, /300|office:value="12"/)
  const line = '"3","4","12","0","0"\n'
  assert.deepEqual(checkedSheet([row], line), [row.values])
  for (const s of [
    line.replace('3', '4'),
    line.replace('12', '10'),
    line.replace('"12"', '12'),
    line.replace('12', '12.0'),
    line.trim(),
    line + line,
  ])
    assert.throws(() => checkedSheet([row], s), /SHEET_RESULT/)
})
test('input and reply domain checks agree with runtime bounds', () => {
  for (const [schema, values] of [
    [operand, ['0', '999999', '-999999']],
    [result, ['-999999999999', '999999999999']],
  ]) {
    const domain =
      schema === operand
        ? inputDomain({ provider: 'sheet' }).bind(null, 'a')
        : outputDomain({ provider: 'sheet' })
    for (const v of values) assert.ok(schema.safeParse(v).success && domain(v))
    for (const v of ['-0', ' 1', '+1', '2.0', '01', '0x10', '1e4', '\n', '9999999999999'])
      assert.equal(domain(v), false)
  }
})
test('privacy default, stale caches, pin drift, symlinks and duplicate source approvals', async (t) => {
  const { dir, file, preview, pin } = await setup(t)
  assert.equal(preview.rows, 4)
  assert.equal(preview.cached, 16)
  assert.deepEqual(preview.conflicts, [])
  assert.deepEqual(preview.columns.at(-1).inputColumns, ['A'])
  assert.doesNotMatch(JSON.stringify(preview), /staff.xlsx|B2\+C2|考场|巡视|header|examples/)
  const copy = join(dir, 'copy.xlsx'),
    link = join(dir, 'link.xlsx')
  await copyFile(file, copy)
  await symlink(file, link)
  await assert.rejects(inspectSheet(link), /SHEET_SOURCE/)
  await assert.rejects(loadSheetSources([file, copy]), /SHEET_DUPLICATE_SOURCE/)
  const stale = join(dir, 'stale.xlsx')
  await writeTemplate(stale, ['A', 'B'], [[3, { formula: 'A2+2', cache: 99 }]])
  assert.deepEqual((await inspectSheet(stale)).conflicts, [{ column: 'B', row: 2 }])
  assert.equal((await inspectSheet(stale, true)).examples[0].cells[1].cache, '99')
  await assert.rejects(learnSheet(stale, pin, 'staff_count', lessons), /SHEET_CHANGED/)
})
test('mapping ambiguity does not consume the final answer; only a valid explicit binding or more teaching resolves it', async (t) => {
  const { file, pin } = await setup(t)
  await assert.rejects(
    learnSheet(file, pin, 'staff_count', ambiguous),
    /SHEET_AMBIGUOUS 2 proctors=D\/E/,
  )
  await assert.rejects(
    learnSheet(file, pin, 'staff_count', ambiguous, ['proctors=D']),
    /SHEET_HOLDOUT_FAILED/,
  )
  await assert.rejects(
    learnSheet(file, pin, 'staff_count', [...lessons, lessons[1]]),
    /SHEET_EXAMPLES/,
  )
  await assert.rejects(
    learnSheet(file, pin, 'staff_count', [example(2, 3), example(3, 40), example(7, 16)]),
    /SHEET_NO_MATCH/,
  )
  for (const b of [['rooms=C'], ['proctors=A'], ['bad=B'], ['rooms=A', 'rooms=A'], ['rooms=A=']])
    await assert.rejects(learnSheet(file, pin, 'staff_count', lessons, b), /SHEET_BINDING/)
  const pinned = await compareSheet(file, pin, ambiguous, ['proctors=E'])
  assert.equal(pinned.status, 'unique')
})
test('neighbor probes cannot reuse any supplied inputs or rely on an arithmetic failure', () => {
  const p = program(grid([1, f('A2+1'), f('A2+IF(A2>3,2,1)')]))
  const task = examples([example(2, 3), example(3, 4), example(4, 6)])
  const { matches } = fitting(p, task)
  assert.equal(matches.length, 2)
  assert.equal(challenge(p, task, matches).winner, undefined)
  assert.throws(() => infer(p, task), /AMBIGUOUS/)
  const q = program(grid([1, f('A2+1'), f('IF(A2>3,1/0,A2+1)')]))
  const qtask = examples([example(2, 3), example(3, 4), example(8, 9)])
  const probe = challenge(q, qtask, fitting(q, qtask).matches)
  assert.equal(probe.winner, undefined)
  assert.ok(probe.tried > probe.valid)
})
test(
  'real Calc agrees on conditionals, signed rounding, range references and column permutations',
  native,
  async () => {
    const t = grid([
      7,
      -3,
      4,
      f('SUM(A2:C2)'),
      f('IF(B2<A2,ROUNDUP(A2/B2,0),0)'),
      f('ROUNDDOWN(-7/2,0)'),
      f('ROUND(-7/2,0)'),
      f('MAX(A2:C2)-MIN(A2:C2)'),
      f('ABS(B2)'),
    ])
    const rows = original(program(t), t).rows
    const app = await snapshot(true)
    assert.deepEqual(await app.calculateSheet(rows), [
      ['7', '-3', '4', '8', '-3', '-3', '-4', '10', '3'],
    ])
  },
)
test(
  'verified questions distinguish two plausible answers but do not select one or publish',
  native,
  async (t) => {
    const { file, pin, tools } = await setup(t)
    const hidden = await compareSheet(file, pin, ambiguous)
    assert.equal(hidden.status, 'question')
    assert.doesNotMatch(JSON.stringify(hidden), /prediction|"input":/)
    const shown = await compareSheet(file, pin, ambiguous, [], true)
    assert.deepEqual(shown.question.input, { rooms: '4' })
    assert.deepEqual(
      shown.question.alternatives.map((a) => a.prediction.proctors),
      ['9', '10'],
    )
    assert.deepEqual(shown.question.counts, [1, 1])
    await assert.rejects(lstat(tools), { code: 'ENOENT' })
  },
)
test(
  'scope requires the reviewed file and alias; mutations stop a connected MCP client',
  native,
  async (t) => {
    const { dir, file, pin, policy, tools } = await setup(t)
    const { declaration } = await learnSheet(file, pin, 'staff_count', lessons)
    await saveTool(tools, learned(declaration))
    const all = await loadTools(tools),
      c = all[0].contract
    assert.doesNotMatch(JSON.stringify(all), /staff\.xlsx|监考|B2\+C2|rooms":"2"/)
    const sources = await loadSheetSources([file])
    assert.deepEqual((await resolveGrants(policy)).scope(all).allowSheetTool, ['staff_count'])
    for (const patch of [
      { allowSheet: [] },
      { allowSheetTool: [] },
      { allowSheetTool: ['wrong'] },
      { allowSheet: [], allowCalc: true, allowOffice: true },
    ])
      await assert.rejects(runtimeFor(tools, { ...policy, ...patch }), /No tools authorized/)
    await assert.rejects(
      runtimeFor(tools, { ...policy, allowWrite: ['staff_count'] }),
      /Write permission/,
    )
    for (const patch of [
      { outputColumns: ['D'] },
      { inputColumns: ['B'] },
      { training: 0 },
      { rows: 39 },
    ])
      assert.equal(capability.safeParse({ ...all[0], contract: { ...c, ...patch } }).success, false)
    for (const patch of [
      { version: '7.2.1' },
      { engineDigest: '1'.repeat(64) },
      { programDigest: '2'.repeat(64) },
    ])
      await assert.rejects(runSheet({ ...c, ...patch }, { rooms: '3' }, sources), /SHEET_CHANGED/)
    const revised = join(dir, 'revised.xlsx')
    await staffing(revised, true)
    await withClient(tools, policy, async (client) => {
      assert.deepEqual(await call(client, 'staff_count', { rooms: '5' }), { proctors: '12' })
      await assert.rejects(call(client, 'staff_count', { rooms: '03' }), /SHEET_INPUT/)
      await copyFile(revised, file)
      await assert.rejects(call(client, 'staff_count', { rooms: '5' }), /SHEET_CHANGED/)
    })
  },
)
test(
  'CLI blocks unconfirmed experiments and requires unchanged teaching evidence on upgrade',
  native,
  async (t) => {
    const { dir, file, pin, tools } = await setup(t)
    const { run, save } = commands(dir)
    await save('lesson.json', lessons)
    const cmd = [
      'learn-sheet',
      file,
      '--name',
      'staff_count',
      '--pin',
      pin,
      '--examples',
      'lesson.json',
      '--tools',
      tools,
    ]
    await assert.rejects(run(...cmd), /confirm-sheet/)
    const report = await run(...cmd, '--confirm-sheet')
    assert.deepEqual(report.outputs, [{ name: 'proctors', column: 'E' }])
    const old = JSON.parse(await readFile(report.file, 'utf8'))
    const next = join(dir, 'next.xlsx')
    await staffing(next, true)
    const current = await inspectSheet(next)
    await assert.rejects(
      learnSheet(next, current.sourceDigest, report.name, lessons, [], old.contract),
      /SHEET_NO_MATCH/,
    )
    await assert.rejects(
      learnSheet(
        next,
        current.sourceDigest,
        report.name,
        [lessons[0], example(3, 8), ...lessons.slice(2)],
        [],
        old.contract,
      ),
      /SHEET_PREVIOUS/,
    )
    await assert.rejects(
      learnSheet(next, current.sourceDigest, 'other', lessons, [], old.contract),
      /SHEET_PREVIOUS/,
    )
  },
)
