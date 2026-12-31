import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { commands, using } from '../walkthrough/support.mjs'
import { rows, samples } from './samples.mjs'

const cell = z
  .string()
  .min(1)
  .max(256)
  .refine((x) => x === x.trim() && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(x))
const index = z.int().min(0).max(3)
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const publish = z.strictObject({ index, pin: digest, approved: z.literal(true) })
const trial = z.strictObject({ index, value: cell })
const valid = (ok) => {
  if (!ok) throw new Error('DESK_SCOPE')
}
const tableExtensions = new Set([
  '.csv',
  '.tsv',
  '.json',
  '.xlsx',
  '.ods',
  '.sqlite',
  '.sqlite3',
  '.db',
])

function explain(error) {
  const message = String(error.stderr || error.message)
  if (/ADAPT_PIN|ADAPT_CHANGED/.test(message))
    return { error: '文件或审核范围已变化，旧预览作废。请重新预览和确认。', code: 'ADAPT_PIN' }
  if (/HOLDOUT/.test(message)) return { error: '最后一行独立验收未通过。请核对答案和所选来源。' }
  if (/AMBIGUOUS/.test(message))
    return { error: '有多种可能的列对应关系。请添加能区分它们的示范。' }
  if (/NO_MATCH|NO_ROUTE/.test(message))
    return { error: '找不到匹配的列。请核对训练示范与当前文件。' }
  if (/PREVIOUS/.test(message)) return { error: '上次的记录和本次示范不一致。请在新目录中重试。' }
  if (/DESK_SCOPE/.test(message)) return { error: '来源或配置与审核范围不符。请重新检查。' }
  if (/DATASET_(?!EXAMPLES)/.test(message))
    return { error: '表格未通过检查。请使用不含敏感信息的单表文件。' }
  return { error: '请检查字段名、输入唯一性及每列的训练值。请勿使用保留名称。' }
}

export async function session(options) {
  const custom = options.file.map((f) => resolve(f))
  if (
    (options.check && custom.length) ||
    custom.length > 4 ||
    new Set(custom).size !== custom.length ||
    custom.some((f) => !tableExtensions.has(extname(f).toLowerCase()))
  )
    throw new Error('DESK_OPTIONS')
  const dist = options.installed
    ? resolve('node_modules/any2mcp/dist')
    : fileURLToPath(new URL('../../dist', import.meta.url))
  const load = (part) => import(pathToFileURL(join(dist, part + '.js')).href)
  const { transportOptions } = await load('client')
  const { parameter } = await load('json/contract')
  const { snapshot } = await load('dataset/reader')
  const draft = z
    .strictObject({
      index,
      name: parameter,
      fields: z.array(parameter).min(2).max(4),
      rows: z.array(z.array(cell).min(2).max(4)).min(3).max(7),
    })
    .refine(
      (d) =>
        d.rows.every((r) => r.length === d.fields.length) &&
        new Set(d.fields.map((f) => f.toLowerCase())).size === d.fields.length,
    )
  const dir = resolve(options.out)
  await mkdir(dirname(dir), { recursive: true, mode: 0o700 })
  await mkdir(dir, { mode: 0o700 })
  const root = await realpath(dir)
  const demo = !custom.length
  const files = demo ? await samples(root, load) : custom
  const { run, read } = commands(root, options.installed)
  const saved = new Map()
  const info = {
    demo,
    files: files.map((f, i) => (demo ? basename(f) : i + 1 + ' · ' + basename(f))),
    fields: demo ? ['show', 'hall', 'minutes'] : ['item', 'value'],
    rows: demo ? rows : Array.from({ length: 3 }, () => ['', '']),
  }
  let frozen, reviewed, last

  // One short-lived lesson for exactly one CLI invocation. No submitted paths.
  async function invoke(command, lesson, i, ...args) {
    const temp = await mkdtemp(join(root, '.lesson-'))
    try {
      const file = join(temp, 'lesson.json')
      await writeFile(file, JSON.stringify(lesson), { flag: 'wx', mode: 0o600 })
      return await run(
        command,
        file,
        '--source',
        'records=' + files[i],
        ...(last ? ['--previous', join(root, last.bundle, 'adapt.json')] : []),
        ...args,
      )
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
  }
  async function preview(raw) {
    const { index: i, fields, name, rows } = draft.parse(raw)
    valid(files[i] && !saved.has(i))
    const examples = rows.map(([key, ...rest]) => ({
      input: { [fields[0]]: key },
      output: Object.fromEntries(rest.map((x, j) => [fields[j + 1], x])),
    }))
    const lesson = { version: 1, name, examples }
    valid(!frozen || same(lesson, frozen))
    const trace = await invoke('preview-adapt', lesson, i)
    const [source] = trace.sources
    valid(
      trace.ready &&
        !trace.confirmRun &&
        !trace.confirmRead &&
        trace.sources.length === 1 &&
        source.name === 'records' &&
        source.provider === 'dataset' &&
        !source.run &&
        (!last || trace.previous === last.checksum),
    )
    const { sourceDigest, format, rows: count, columns } = source
    const summary = {
      index: i,
      pin: trace.pin,
      lessonDigest: trace.lessonDigest,
      sourceDigest,
      format,
      count,
      columns,
      change: trace.changes?.[0],
    }
    reviewed = { lesson, summary, fields }
    return summary
  }

  // The configuration is evidence, not a source of executable commands.
  async function transport(item) {
    const path = join(root, item.bundle)
    const config = transportOptions(join(path, 'tools'), {
      allowOrigin: [],
      allowWrite: [],
      allowDataset: [files[item.index]],
      only: ['records'],
      pin: item.runtimePin,
      workflow: [join(path, item.name + '.json')],
    })
    const actual = await read(join(item.bundle, 'mcp.json'))
    valid(same(actual, { mcpServers: { any2mcp: JSON.parse(JSON.stringify(config)) } }))
    return config
  }
  async function generate(raw, prior) {
    const { index: i, pin } = publish.parse(raw)
    valid(prior && prior.summary.pin === pin && prior.summary.index === i && !saved.has(i))
    const { lesson, summary, fields } = prior
    const bundle = saved.size ? 'bundle-' + (saved.size + 1) : 'bundle'
    const report = await invoke(
      'adapt',
      lesson,
      i,
      '--pin',
      pin,
      '--confirm-samples',
      '--out',
      join(root, bundle),
    )
    const receipt = await read(join(bundle, 'adapt.json'))
    const { contract } = await read(join(bundle, 'tools/records.json'))
    valid(
      report.name === lesson.name &&
        report.mode === 'workflow' &&
        report.verification.passed === lesson.examples.length &&
        report.selected.length === 1 &&
        report.selected[0].name === 'records' &&
        report.selected[0].provider === 'dataset' &&
        digest.safeParse(report.pin).success &&
        receipt.pin === pin &&
        receipt.runtimePin === report.pin &&
        receipt.lessonDigest === summary.lessonDigest &&
        contract.sourceDigest === summary.sourceDigest &&
        contract.provider === 'dataset' &&
        same(
          contract.outputs.map((o) => o.name),
          fields.slice(1),
        ),
    )
    const item = {
      ...summary,
      bundle,
      name: lesson.name,
      runtimePin: report.pin,
      checksum: receipt.checksum,
      fields,
      positions: [contract.keyColumn, ...contract.selected],
      passed: report.verification.passed,
    }
    await transport(item)
    saved.set(i, item)
    last = item
    frozen = lesson
    return item
  }
  async function train(raw) {
    const prior = reviewed
    reviewed = null
    try {
      return await (raw && Object.hasOwn(raw, 'pin') ? generate(raw, prior) : preview(raw))
    } catch (error) {
      return explain(error)
    }
  }
  async function ask(raw) {
    try {
      const { index: i, value } = trial.parse(raw)
      const item = saved.get(i)
      valid(item)
      const { source } = await snapshot(files[i])
      if (source.sourceDigest !== item.sourceDigest)
        return { error: '来源已变化。请在新目录中重新审核与生成。' }
      return await using(await transport(item), async ({ client, request }) => {
        const { tools, nextCursor } = await client.listTools()
        valid(!nextCursor && tools.length === 1 && tools[0].name === item.name)
        const response = await request(item.name, { [item.fields[0]]: value })
        if (response.isError) return { error: '查询被拒绝。请检查表中是否存在该查找值。' }
        const result = response.structuredContent
        valid(
          result &&
            Object.keys(result).length === item.fields.length - 1 &&
            item.fields.slice(1).every((f) => typeof result[f] === 'string'),
        )
        return { result }
      })
    } catch {
      return { error: '调用未通过检查。请核对输入、文件版本和已保存的配置。' }
    }
  }
  return { root, files, info, train, ask, saved, transport, load }
}
