import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { commands, using } from '../walkthrough/support.mjs'
import { compileWat } from '../wasm/demo.mjs'

const asset = (p) => fileURLToPath(new URL(p, import.meta.url))
const name = 'ticket_change'
const datasets = ['original.csv', 'replacement.tsv']
const prices = [
  [
    ['OLD-01', 128, 136],
    ['OLD-02', 185, 193],
    ['OLD-03', 210, 218],
    ['OLD-04', 96, 104],
    ['OLD-05', 180, 188],
    ['OLD-06', 260, 271],
  ],
  [
    ['NEW-01', 168, 176],
    ['NEW-02', 158, 166],
    ['NEW-03', 298, 306],
    ['NEW-04', 159, 167],
    ['NEW-05', 240, 252],
    ['NEW-06', 210, 225],
  ],
]
// Independently authored synthetic ticket stubs. Never derive these amounts
// from candidate outputs or include them in the discovery request by default.
const stubs = [
  [
    { code: 'OLD-01', show: '暮光序曲', amount: '136' },
    { code: 'OLD-02', show: '山海之间', amount: '193' },
  ],
  [
    { code: 'NEW-01', show: '春日回声', amount: '176' },
    { code: 'NEW-02', show: '秋夜小剧场', amount: '166' },
  ],
]
const examples = [
  ['OLD-01', 'NEW-01', '40'],
  ['OLD-02', 'NEW-02', '-27'],
  ['OLD-03', 'NEW-03', '88'],
  ['OLD-04', 'NEW-04', '63'],
].map(([original, replacement, extra]) => ({ input: { original, replacement }, output: { extra } }))
const rules = [
  { from: 'input.original', to: 1, argument: 'key' },
  { from: 'input.replacement', to: 2, argument: 'key' },
  ...[2, 3].flatMap((field) => [
    { from: 1, to: 3, field, argument: 'held' },
    { from: 2, to: 3, field, argument: 'inventory' },
  ]),
  { from: 3, to: 'output.extra', field: 'result' },
]
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const source = z.union([z.literal(1), z.literal(2)])
const amount = z.string().regex(/^(?:0|[1-9]\d{0,3})$/)
const command = z.discriminatedUnion('step', [
  z.strictObject({ step: z.literal('compare'), approved: z.literal(true) }),
  z.strictObject({ step: z.literal('view'), source }),
  z.strictObject({ step: z.literal('apply'), source, values: z.tuple([amount, amount]) }),
])
const input = z.strictObject({
  original: z.string().regex(/^OLD-\d{2}$/),
  replacement: z.string().regex(/^NEW-\d{2}$/),
})

function requireResult(valid) {
  if (!valid) throw new Error('OBSERVE_UNEXPECTED')
}

function selectedColumn(graph, sources) {
  const minus = graph.steps.find((s) => s.source === 3)
  requireResult(
    graph.steps.length === 3 &&
      minus?.tool === 'difference' &&
      graph.outputs.extra === minus.id + '.result',
  )
  const choices = [1, 2].map((index) => {
    const step = graph.steps.find((s) => s.source === index)
    const field = step?.fields?.[0]
    requireResult(
      step?.snapshot === sources[index - 1].snapshot &&
        step?.fields?.length === 1 &&
        field.key === 1 &&
        step.args.key === (index === 1 ? 'input.original' : 'input.replacement') &&
        minus.args[index === 1 ? 'held' : 'inventory'] === step.id + '.' + field.alias,
    )
    return field.column
  })
  requireResult(choices[0] === choices[1] && [2, 3].includes(choices[0]))
  return choices[0]
}

export async function session(opts) {
  const folder = resolve(opts.out)
  await mkdir(dirname(folder), { recursive: true, mode: 0o700 })
  await mkdir(folder, { mode: 0o700 })
  const root = await realpath(folder)
  const { read, save, run } = commands(root, opts.installed)
  const runtime = opts.installed ? resolve('node_modules/any2mcp/dist') : asset('../../dist')
  const { transportOptions } = await import(pathToFileURL(join(runtime, 'client.js')).href)
  const bundle = join(root, 'bundle'),
    files = datasets.map((f) => join(root, f)),
    wasm = join(root, 'difference.wasm')
  const sources = []
  for (const [i, file] of files.entries()) {
    const content =
      [['code', 'face', 'total'], ...prices[i]].map((row) => row.join(i ? '\t' : ',')).join('\n') +
      '\n'
    await writeFile(file, content, { flag: 'wx', mode: 0o600 })
    sources.push({ kind: 'dataset', snapshot: sha(content) })
  }
  sources.push({ kind: 'catalog', name: 'difference' })
  const base = { version: 1, topology: 'graph', name, sources, maxSteps: 3, examples }
  await save('request.json', base)
  let policy,
    ready,
    scope,
    question,
    published,
    viewed,
    busy = false
  async function preview(file) {
    const p = await run('preview-discovery', file, '--tools', 'catalog')
    requireResult(
      p.scope && p.policy.version === 1 && p.policy.scope === p.scope && same(p.policy.rules, []),
    )
    return p
  }
  async function prepare() {
    const bytes = await compileWat(await readFile(asset('../wasm/stock.wat'), 'utf8'))
    await writeFile(wasm, bytes, { flag: 'wx', mode: 0o600 })
    const result = await run(
      'learn-wasm',
      wasm,
      '--name',
      'difference',
      '--examples',
      asset('../wasm/examples.json'),
      '--confirm-wasm',
      '--tools',
      'catalog',
    )
    requireResult(
      result.authorization === 'none' &&
        result.exportName === 'available' &&
        same(result.parameters, ['inventory', 'held']),
    )
    const p = await preview('request.json')
    scope = p.scope
    policy = { ...p.policy, rules }
    await save('policy.json', policy)
  }
  async function discover(request, policyPath = 'policy.json', destination = bundle) {
    try {
      return await run(
        'discover',
        request,
        '--tools',
        'catalog',
        '--only',
        'difference',
        '--confirm-samples',
        '--allow-dataset',
        files[0],
        '--allow-dataset',
        files[1],
        '--allow-wasm',
        wasm,
        '--flow-policy',
        policyPath,
        '--out',
        destination,
      )
    } catch (e) {
      if (e.code === 2 && e.stdout) {
        const report = JSON.parse(e.stdout)
        if (report.status === 'ambiguous') return report
      }
      const code = String(e.stderr ?? '').match(/\b(?:DISCOVER|GENERATE)_[A-Z_]+\b/)?.[0]
      throw new Error(code ?? 'OBSERVE_DISCOVERY')
    }
  }
  async function compare() {
    await (ready ??= prepare())
    requireResult(same(await read('request.json'), base) && same(await read('policy.json'), policy))
    const report = await discover('request.json')
    requireResult(report.status === 'ambiguous' && report.candidates.length === 2)
    const columns = report.candidates.map((candidate) => selectedColumn(candidate, sources)).sort()
    requireResult(same(columns, [2, 3]))
    const q = report.observationQuestion
    requireResult(
      [1, 2].includes(q?.source) &&
        same(q.rows, [1, 2]) &&
        q.groups === 2 &&
        q.largest === 1 &&
        report.flow.scope === scope &&
        report.flow.rules === rules.length,
    )
    question = { source: q.source, rows: q.rows }
    return { columns, question, scope }
  }
  async function apply({ source, values }) {
    if (!question || source !== viewed || values[0] === values[1])
      return { error: '请从同一侧的两张票根分别抄录两个不同金额。' }
    const dir = await mkdtemp(join(root, '.observation-'))
    try {
      const request = join(dir, 'request.json')
      await save(request.slice(root.length + 1), {
        ...base,
        observations: [{ name: 'ticketAmount', source, values }],
      })
      const p = await preview(request)
      requireResult(p.scope === scope && same(await read('policy.json'), policy))
      const report = await discover(request)
      if (report.status === 'ambiguous')
        return { error: '现有观察仍不能区分两种解释，请检查票根和所选分支。' }
      requireResult(report.status === 'published' && report.verification.passed === 4)
      const { graph, observations, flow } = report.discovery
      const column = selectedColumn(graph, sources)
      requireResult(
        flow.scope === scope &&
          flow.rules === rules.length &&
          observations.length === 1 &&
          observations[0].name === 'ticketAmount' &&
          same(observations[0].rows, [1, 2]) &&
          same(observations[0].compatible, [
            {
              step: graph.steps.findIndex((s) => s.source === source) + 1,
              source,
              field: column,
            },
          ]),
      )
      const selected = report.selected.map((s) => s.name)
      const paths = selected
        .filter((k) => k !== 'difference')
        .map((k) => files[graph.steps.find((s) => s.tool === k).source - 1])
      const definition = join(bundle, name + '.json')
      const config = transportOptions(join(bundle, 'tools'), {
        allowOrigin: [],
        allowWrite: [],
        allowWasm: [wasm],
        allowDataset: paths,
        only: selected,
        pin: report.pin,
        ...(report.mode === 'team' ? { team: definition } : { workflow: [definition] }),
      })
      requireResult(
        same(
          (await read('bundle/mcp.json')).mcpServers.any2mcp,
          JSON.parse(JSON.stringify(config)),
        ),
      )
      published = { name, report, config, column, source }
      return { name, column, source, pin: report.pin, passed: report.verification.passed }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  async function train(raw) {
    const req = command.safeParse(raw)
    if (!req.success || busy || published) return { error: '请检查勾选、分支及两个整数金额。' }
    busy = true
    try {
      const data = req.data
      if (data.step === 'compare') return await compare()
      if (!question) return { error: '请先完成初次比较。' }
      if (data.step === 'view') {
        viewed = data.source
        return { tickets: stubs[viewed - 1] }
      }
      return await apply(data)
    } catch (e) {
      if (/NO_MATCH|NO_ROUTE|OBSERVATION/.test(e.message))
        return { error: '这两笔记录无法同时解释示范，请核对票号、金额和行序。' }
      if (e.message.includes('HOLDOUT')) return { error: '独立验收未通过，请检查示范。' }
      if (e.message.includes('POLICY') || e.message.includes('FLOW'))
        return { error: '授权范围不允许本次传递，请核对独立策略。' }
      return { error: '未通过校验。请检查本机安装或使用新的输出目录重试。' }
    } finally {
      busy = false
    }
  }
  async function ask(raw) {
    const keys = input.safeParse(raw)
    if (!published || !keys.success) return { error: '请先完成验证，并填写两个有效票号。' }
    try {
      return await using(published.config, async ({ client, request }) => {
        const list = await client.listTools()
        requireResult(!list.nextCursor && list.tools.length === 1 && list.tools[0].name === name)
        const result = await request(name, keys.data)
        const extra = result.structuredContent?.extra
        requireResult(!result.isError && typeof extra === 'string' && /^-?\d+$/.test(extra))
        return { extra }
      })
    } catch {
      return { error: '无法核价，请检查票号、文件和工具版本。' }
    }
  }
  async function checkBlocked() {
    requireResult(opts.check && question && !published)
    await save('restricted.json', {
      ...policy,
      rules: rules.filter((r) => r.to !== 'output.extra'),
    })
    return discover('request.json', 'restricted.json', join(root, 'blocked'))
  }
  return {
    root,
    info: { name, examples },
    train,
    ask,
    checkBlocked,
    get published() {
      return published
    },
  }
}
