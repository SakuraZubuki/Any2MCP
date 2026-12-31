import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const f = (formula) => ({ formula })
// Each hand-checked case lists the public inputs followed by the public
// answers. Only the first three teach the mapping. The fourth is held out;
// the fifth is reserved for the isolated, single-operation MCP profile.
const templates = [
  {
    name: 'sheet_print_run',
    headers: ['每张版位', '印数', '校样用纸', '正印张数', '总用纸', '末张空位'],
    rows: [
      [10, 81, 2],
      [4, 20, 3],
    ],
    cells: (r, [slots, copies, proofs]) => [
      slots,
      copies,
      proofs,
      f(`ROUNDUP(B${r}/$A${r},0)`),
      f(`SUM(C${r}:D${r})`),
      f(`D${r}*A${r}-B${r}`),
    ],
    inputs: { slots: 'A', copies: 'B', proofs: 'C' },
    outputs: { sheets: 'E', blanks: 'F' },
    cases: [
      [9, 118, 2, 16, 8],
      [6, 60, 3, 13, 0],
      [12, 7, 1, 2, 5],
      [8, 129, 4, 21, 7],
      [16, 317, 5, 25, 3],
    ],
  },
  {
    name: 'sheet_restock',
    headers: ['库存', '需求量', '结余', '目标库存', '未交付', '补货量'],
    rows: [
      [50, 22, 11],
      [12, 25, 5],
    ],
    cells: (r, [stock, demand, target]) => [
      stock,
      demand,
      f(`MAX(A${r}-B${r},0)`),
      target,
      f(`MAX(B${r}-A${r},0)`),
      f(`IF(C${r}<$D${r},D${r}-C${r},0)+E${r}`),
    ],
    inputs: { stock: 'A', demand: 'B', target: 'D' },
    outputs: { remaining: 'C', backlog: 'E', reorder: 'F' },
    cases: [
      [35, 12, 20, 23, 0, 0],
      [18, 7, 24, 11, 0, 13],
      [15, 22, 5, 0, 7, 12],
      [100, 73, 30, 27, 0, 3],
      [41, 57, 13, 0, 16, 29],
    ],
  },
  {
    name: 'sheet_video_cut',
    headers: [
      '片段数',
      '单段秒数',
      '原片秒数',
      '转场重叠秒数',
      '重叠总秒数',
      '成片秒数',
      '占用整分钟',
    ],
    rows: [
      [4, 20, 3],
      [2, 30, 5],
    ],
    cells: (r, [clips, duration, overlap]) => [
      clips,
      duration,
      f(`A${r}*B${r}`),
      overlap,
      f(`MAX(0,A${r}-1)*MIN($B${r},D${r})`),
      f(`C${r}-E${r}`),
      f(`ROUNDUP(F${r}/60,0)`),
    ],
    inputs: { clips: 'A', duration: 'B', overlap: 'D' },
    outputs: { seconds: 'F', minutes: 'G' },
    cases: [
      [5, 30, 2, 142, 3],
      [1, 90, 4, 90, 2],
      [12, 9, 1, 97, 2],
      [7, 12, 3, 66, 2],
      [16, 20, 4, 260, 5],
    ],
  },
  {
    name: 'sheet_roll_cut',
    headers: ['卷材长度', '单端损耗', '净长', '单件长度', '件数', '余料长度'],
    rows: [
      [850, 10, 100],
      [180, 5, 15],
    ],
    cells: (r, [length, trim, piece]) => [
      length,
      trim,
      f(`MAX(A${r}-2*$B${r},0)`),
      piece,
      f(`ROUNDDOWN(C${r}/D${r},0)`),
      f(`C${r}-E${r}*D${r}`),
    ],
    inputs: { length: 'A', trim: 'B', piece: 'D' },
    outputs: { pieces: 'E', offcut: 'F' },
    cases: [
      [220, 5, 20, 10, 10],
      [110, 10, 30, 3, 0],
      [15, 10, 4, 0, 0],
      [825, 12, 70, 11, 31],
      [1830, 15, 128, 14, 8],
    ],
  },
  {
    name: 'sheet_group_pass',
    headers: [
      '全票人数',
      '优惠票人数',
      '代金券',
      '全票小计',
      '优惠票小计',
      '原价',
      '团体折后',
      '应付',
    ],
    rows: [
      [5, 5, 3],
      [3, 1, 15],
    ],
    cells: (r, [adults, children, voucher]) => [
      adults,
      children,
      voucher,
      f(`A${r}*18`),
      f(`B${r}*11`),
      f(`SUM(D${r}:E${r})`),
      f(`IF(SUM(A${r}:B${r})>=10,ROUND(F${r}*9/10,0),F${r})`),
      f(`MAX(0,G${r}-$C${r})`),
    ],
    inputs: { adults: 'A', children: 'B', voucher: 'C' },
    outputs: { subtotal: 'F', due: 'H' },
    cases: [
      [2, 1, 5, 47, 42],
      [5, 6, 7, 156, 133],
      [8, 2, 0, 166, 149],
      [9, 3, 10, 195, 166],
      [3, 8, 4, 142, 124],
    ],
  },
]
export const sheetCount = templates.length
export function sheetEntries(root) {
  return templates.map(({ name }) => ({ name, file: join(root, name + '.xlsx') }))
}

function fixture(name) {
  const t = templates.find((t) => t.name === name)
  assert.ok(t, 'Unknown template')
  return t
}
function sample(t, row) {
  assert.equal(row.length, Object.keys(t.inputs).length + Object.keys(t.outputs).length)
  const columns = [...row]
  const fields = (map) =>
    Object.fromEntries(Object.keys(map).map((k) => [k, String(columns.shift())]))
  const item = { input: fields(t.inputs), output: fields(t.outputs) }
  return item
}
export function sheetTrial(name) {
  const t = fixture(name)
  const { input, output } = sample(t, t.cases.at(-1))
  return [input, output]
}

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
async function workbook(t) {
  // Keep optional fixture dependencies out of the default library startup.
  const { templateParts } = await import('../sheet/workbook.mjs')
  const { archive } = await import('../xlsx/workbook.mjs')
  return archive(
    templateParts(
      t.headers,
      t.rows.map((values, i) => t.cells(i + 2, values)),
    ),
  )
}

export async function checkSheetContract(name, contract) {
  const t = fixture(name)
  assert.equal(contract.operation, name)
  assert.equal(contract.sourceDigest, digest(await workbook(t)))
  for (const side of ['input', 'output']) {
    const fields = contract[side + 's']
    assert.deepEqual(
      Object.fromEntries(fields.map(({ name }, i) => [name, contract[side + 'Columns'][i]])),
      t[side + 's'],
    )
  }
}

export async function includeSheets(root, run, save) {
  const flags = [],
    summaries = []
  const seen = new Set()
  for (const { name, file } of sheetEntries(root)) {
    const t = fixture(name)
    const data = await workbook(t)
    const pin = digest(data)
    assert.ok(!seen.has(pin))
    seen.add(pin)
    await writeFile(file, data, { mode: 0o600, flag: 'wx' })
    const preview = await run('inspect-sheet', file)
    assert.equal(preview.sourceDigest, pin)
    assert.equal(preview.authorization, 'none')
    assert.equal(preview.cached, 0)
    assert.equal(preview.rows, t.rows.length)
    const examples = name + '-examples.json'
    const lesson = t.cases.slice(0, -1).map((row) => sample(t, row))
    const arity = Object.keys(t.inputs).length
    assert.equal(
      new Set(
        [...t.rows, ...t.cases.map((row) => row.slice(0, arity))].map((row) => JSON.stringify(row)),
      ).size,
      t.rows.length + t.cases.length,
    )
    await save(examples, lesson)
    const { file: manifest, ...verified } = await run(
      'learn-sheet',
      file,
      '--pin',
      pin,
      '--name',
      name,
      '--examples',
      examples,
      '--confirm-sheet',
      '--tools',
      'tools',
    )
    assert.ok(manifest)
    assert.equal(verified.name, name)
    assert.equal(verified.authorization, 'none')
    assert.equal(verified.sourceDigest, pin)
    assert.equal(verified.graphDigest, preview.graphDigest)
    assert.deepEqual(verified.conflicts, [])
    assert.equal(verified.training, 3)
    assert.equal(verified.heldOut, 1)
    for (const side of ['inputs', 'outputs'])
      assert.deepEqual(
        Object.fromEntries(verified[side].map(({ name, column }) => [name, column])),
        t[side],
      )
    summaries.push(verified)
    flags.push('--allow-sheet', file, '--allow-sheet-tool', name)
  }
  await save('sheet-kit.json', summaries)
  return flags
}
