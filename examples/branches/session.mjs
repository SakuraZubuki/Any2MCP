import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { commands, using } from '../walkthrough/support.mjs'
import { writeWorkbook } from '../ods/workbook.mjs'
import { compileWat } from '../wasm/demo.mjs'

const asset = (name) => fileURLToPath(new URL(name, import.meta.url))
const inventory = [
  ['LOT-A', 72],
  ['LOT-B', 46],
  ['LOT-C', 115],
  ['LOT-D', 39],
  ['LOT-E', 108],
  ['LOT-F', 22],
  ['LOT-G', 99],
  ['LOT-H', 53],
]
const orders = [
  ['WO-01', 18],
  ['WO-02', 57],
  ['WO-03', 80],
  ['WO-04', 39],
  ['WO-05', 21],
  ['WO-06', 136],
  ['WO-07', 45],
  ['WO-08', 26],
]
const demoRows = [
  ['LOT-A', 'WO-01', '72', '18', '54'],
  ['LOT-B', 'WO-02', '46', '57', '-11'],
  ['LOT-C', 'WO-03', '115', '80', '35'],
  ['LOT-D', 'WO-04', '39', '39', '0'],
]
const key = z
  .string()
  .min(1)
  .max(256)
  .refine((s) => s === s.trim() && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(s))
const inputs = z.tuple([key, key])
const field = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/)
  .refine((s) => !(s in Object.prototype) && s !== 'prototype')
const fields = z
  .array(field)
  .length(5)
  .refine((names) => new Set(names.map((n) => n.toLowerCase())).size === 5)
const integer = z
  .string()
  .max(11)
  .regex(/^(?:0|-?[1-9]\d*)$/)
  .refine((s) => Number(s) >= -2147483648 && Number(s) <= 2147483647)
const request = z.strictObject({
  confirmed: z.literal(true),
  name: field,
  fields,
  rows: z
    .array(z.tuple([key, key, integer, integer, integer]))
    .min(4)
    .max(6),
})
const record = (names, values) => Object.fromEntries(names.map((n, i) => [n, values[i]]))

export function lesson(raw) {
  const parsed = request.safeParse(raw)
  if (!parsed.success) throw new Error('BRANCH_FIELDS')
  const { name, fields, rows } = parsed.data
  for (const i of [0, 1]) {
    const keys = rows.slice(0, -1).map((row) => row[i].normalize('NFC'))
    if (new Set(keys).size !== keys.length) throw new Error('BRANCH_KEYS')
  }
  if (fields.some((_, i) => new Set(rows.slice(0, -2).map((row) => row[i])).size < 2))
    throw new Error('BRANCH_VARIATION')
  const examples = rows.map((row) => ({
    input: record(fields.slice(0, 2), row.slice(0, 2)),
    output: record(fields.slice(2), row.slice(2)),
  }))
  return {
    version: 1,
    topology: 'graph',
    name,
    sources: [{ kind: 'dataset' }, { kind: 'catalog', name: 'difference' }],
    examples,
  }
}

function explanation(e) {
  const code = e?.message ?? ''
  if (code === 'BRANCH_FIELDS')
    return '请确认范围，填写不同的英文字段名和完整示范。结果须为 32 位整数。'
  if (code === 'BRANCH_KEYS') return '训练和来源验收中，同一输入列的查找键不能重复。'
  if (code === 'BRANCH_VARIATION') return '每一列至少需要两种不同的训练值。请调整训练行。'
  if (code.includes('HOLDOUT')) return '留出的示范未通过。请核对两行验收数据及文件内容。'
  if (code.includes('NO_MATCH') || code.includes('NO_ROUTE'))
    return '没有找到一致的步骤。请检查示范的键、数字和差值方向。'
  if (code.includes('LIMIT')) return '可选步骤数量超出预算。请减少候选文件或无关列。'
  if (code.includes('DATASET')) return '请检查文件格式、大小、重复快照和敏感表头。'
  if (code.includes('AMBIGUOUS')) return '有多个符合条件的方案，请添加能区分它们的训练行。'
  if (code.includes('NAMES') || code.includes('FIELDS'))
    return '请使用不同的英文字段名，并避免保留名称。'
  return '学习未完成。请检查示范和文件，或使用新的输出目录重试。'
}

function fileLabel(files, file) {
  const name = basename(file)
  return files.some((other) => other !== file && basename(other) === name)
    ? '文件 ' + (files.indexOf(file) + 1) + ' · ' + name
    : name
}

// Reconstruct the transport using only the approved paths and the returned pin.
// Never run a command, script path or extra grants supplied by the front end.
async function verifiedTask(bundle, report, files, wasm, load) {
  const { transportOptions } = await load('client')
  const { snapshot } = await load('dataset/reader')
  const sourceFiles = new Map()
  for (const file of files) sourceFiles.set((await snapshot(file)).source.sourceDigest, file)
  const tools = join(bundle, 'tools')
  const steps = report.discovery.graph.steps
  const datasets = [],
    names = [],
    labels = {}
  for (const { name, provider } of report.selected) {
    const item = steps.find((step) => step.tool === name)
    if (!item) throw new Error('BRANCH_CHANGED')
    names.push(name)
    if (provider === 'dataset') {
      const file = sourceFiles.get(item.snapshot)
      if (!file) throw new Error('BRANCH_CHANGED')
      if (!datasets.includes(file)) datasets.push(file)
      labels[name] = fileLabel(files, file)
    } else if (name === 'difference' && provider === 'wasm') labels[name] = 'difference · WASM'
    else throw new Error('BRANCH_SOURCE')
  }
  const path = join(bundle, report.name + '.json')
  const expected = transportOptions(tools, {
    allowOrigin: [],
    allowWrite: [],
    allowDataset: datasets,
    allowWasm: names.includes('difference') ? [wasm] : [],
    only: names,
    pin: report.pin,
    ...(report.mode === 'team' ? { team: path } : { workflow: [path] }),
  })
  const saved = JSON.parse(await readFile(join(bundle, 'mcp.json'), 'utf8')).mcpServers.any2mcp
  if (!isDeepStrictEqual(saved, JSON.parse(JSON.stringify(expected))))
    throw new Error('BRANCH_CONFIG')
  return { config: expected, labels }
}

export async function session(opts) {
  const custom = opts.file ?? []
  if (
    custom.length &&
    (opts.check ||
      custom.length < 2 ||
      custom.length > 4 ||
      new Set(custom.map((file) => resolve(file))).size !== custom.length)
  )
    throw new Error('BRANCH_OPTIONS')
  const installation = opts.installed ? resolve('node_modules/any2mcp/dist') : asset('../../dist')
  const load = (part) => import(pathToFileURL(join(installation, part + '.js')).href)
  const { discoverFrom } = await load('discover/index')
  const folder = resolve(opts.out)
  await mkdir(dirname(folder), { recursive: true, mode: 0o700 })
  await mkdir(folder, { mode: 0o700 })
  const root = await realpath(folder)
  const demo = !custom.length
  const files = demo
    ? [join(root, 'inventory.csv'), join(root, 'orders.ods')]
    : custom.map((file) => resolve(file))
  if (demo) {
    await writeFile(
      files[0],
      [['lot', 'count'], ...inventory].map((row) => row.join(',')).join('\n') + '\n',
      { flag: 'wx', mode: 0o600 },
    )
    await writeWorkbook(files[1], [['order', 'required'], ...orders])
  }
  const directory = join(root, 'catalog'),
    bundle = join(root, 'bundle'),
    wasm = join(root, 'difference.wasm')
  const { run } = commands(root, opts.installed)
  const policy = {
    allowWrite: [],
    allowOrigin: [],
    allowDataset: files,
    allowWasm: [wasm],
    only: ['difference'],
    confirmSamples: true,
    confirmHandoffs: true,
  }
  async function prepare() {
    const bytes = await compileWat(await readFile(asset('../wasm/stock.wat'), 'utf8'))
    await writeFile(wasm, bytes, { mode: 0o600, flag: 'wx' })
    const action = await run(
      'learn-wasm',
      wasm,
      '--name',
      'difference',
      '--examples',
      asset('../wasm/examples.json'),
      '--confirm-wasm',
      '--tools',
      directory,
    )
    if (
      action.exportName !== 'available' ||
      !isDeepStrictEqual(action.parameters, ['inventory', 'held']) ||
      action.authorization !== 'none'
    )
      throw new Error('BRANCH_WASM')
  }
  let prepared,
    published,
    completed = false,
    busy = false
  async function train(raw) {
    if (completed || busy) return { error: '请在新的输出目录中学习。' }
    busy = true
    try {
      const request = lesson(raw)
      await (prepared ??= prepare())
      const report = await discoverFrom(request, directory, bundle, policy)
      if (report.status === 'ambiguous')
        return {
          error: '有 ' + report.candidates.length + ' 个符合条件的方案。请添加能区分它们的训练行。',
        }
      if (report.status !== 'published') throw new Error('BRANCH_REPORT')
      completed = true
      const { config, labels } = await verifiedTask(bundle, report, files, wasm, load)
      const graph = report.discovery.graph
      published = { report, config, name: request.name, fields: raw.fields.slice() }
      return {
        name: request.name,
        fields: raw.fields,
        pin: report.pin,
        passed: report.verification.passed,
        graph,
        labels,
      }
    } catch (e) {
      if (completed)
        return { error: '已生成文件，但运行配置校验失败。请在新目录重新学习。', locked: true }
      return { error: explanation(e) }
    } finally {
      busy = false
    }
  }
  async function ask(raw) {
    const args = inputs.safeParse(raw)
    if (!published || !args.success) return { error: '请先完成学习，再输入两个有效的查找键。' }
    const { config, name, fields } = published
    try {
      return await using(config, async ({ client, request }) => {
        const list = await client.listTools()
        if (list.nextCursor || list.tools.length !== 1 || list.tools[0].name !== name)
          throw new Error()
        const result = await request(name, record(fields.slice(0, 2), args.data))
        const values = result.structuredContent
        if (
          result.isError ||
          !values ||
          Object.keys(values).length !== 3 ||
          fields.slice(2).some((k) => !integer.safeParse(values[k]).success)
        )
          throw new Error()
        return { values: fields.slice(2).map((k) => values[k]) }
      })
    } catch {
      return { error: '无法完成试算。请检查两个查找键，并确认文件和工具未改变。' }
    }
  }
  return {
    root,
    info: {
      demo,
      files: files.map((file) => fileLabel(files, file)),
      name: demo ? 'material_balance' : 'compare_values',
      fields: demo
        ? ['lot', 'order', 'onHand', 'requested', 'balance']
        : ['firstKey', 'secondKey', 'first', 'second', 'delta'],
      rows: demo ? demoRows : Array.from({ length: 4 }, () => Array(5).fill('')),
      trial: demo ? ['LOT-E', 'WO-05'] : ['', ''],
    },
    train,
    ask,
    get published() {
      return published
    },
  }
}
