import { Command } from 'commander'
import { z } from 'zod'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join, dirname, resolve, basename } from 'node:path'
import { copyFile, lstat, mkdir, readFile, realpath } from 'node:fs/promises'
import { withDesk } from '../labels/desk.mjs'
import { commands, using } from '../walkthrough/support.mjs'
import { identifier, localOrigin } from '../../dist/primitives.js'
import { endpoint, readEvidence } from '../../dist/generate/project.js'
import { hints } from './venue.mjs'

const row = z.strictObject({ key: z.string().min(1).max(256), value: z.string().max(4096) })
const form = z.strictObject({
  name: identifier,
  input: identifier,
  output: identifier,
  rows: z.array(row).min(4).max(12),
})
const add = (v, a) => [...a, v]
const asset = (name) => fileURLToPath(new URL(name, import.meta.url))
export async function workspace(opts) {
  const demo = !opts.file?.length && !opts.page?.length && !opts.spec && !opts.icu?.length
  if (
    (opts.check && !demo) ||
    !!opts.origin !== !!opts.spec ||
    !!opts.spec !== !!opts.candidate?.length ||
    (!demo && !opts.file?.length && !opts.page?.length && !opts.spec)
  )
    throw new Error('ROUTE_OPTIONS')
  const location = opts.installed ? resolve('node_modules/any2mcp/dist') : asset('../../dist')
  const load = (name) => import(pathToFileURL(join(location, name + '.js')).href)
  const { snapshot } = await load('dataset/reader')
  const { discoverFrom } = await load('discover/index')
  const folder = resolve(opts.out)
  await mkdir(dirname(folder), { recursive: true, mode: 0o700 })
  await mkdir(folder, { mode: 0o700 })
  const root = await realpath(folder)
  const { read, run } = commands(root, opts.installed)
  const files = demo
    ? ['halls.json', 'alternate.tsv', 'tickets.csv', 'sections.tsv'].map((n) => join(root, n))
    : (opts.file ?? []).map((n) => resolve(n))
  if (demo) for (const file of files) await copyFile(asset(basename(file)), file)
  const sources = [],
    labels = [],
    allowOrigin = new Set()
  const append = (source, title, detail) => {
    sources.push(source)
    labels.push({ title, detail })
  }
  for (const file of files) {
    const { source } = await snapshot(file)
    append(
      { kind: 'dataset', snapshot: source.sourceDigest },
      basename(file),
      source.format.toUpperCase() + ' · ' + source.sourceDigest.slice(0, 10),
    )
  }
  for (const url of opts.page ?? []) {
    if (!endpoint.safeParse(url).success) throw new Error('ROUTE_PAGE')
    allowOrigin.add(new URL(url).origin)
    append({ kind: 'table', url }, '网页表格', url)
  }
  if (opts.spec) {
    if (!localOrigin.safeParse(opts.origin).success || !(await lstat(opts.spec)).isFile())
      throw new Error('ROUTE_SPEC')
    allowOrigin.add(opts.origin)
    append(
      {
        kind: 'spec',
        origin: opts.origin,
        candidates: opts.candidate,
        document: await readEvidence(opts.spec),
      },
      'OpenAPI',
      opts.origin + ' · ' + opts.candidate.join(', '),
    )
  }
  const only = opts.icu ?? []
  if (only.length) {
    if (only.some((n) => !/^icu_[a-z_]+$/.test(n))) throw new Error('ROUTE_ICU')
    const { files } = await run('discover-icu', '--tools', 'catalog')
    for (const name of only) {
      if (!files.includes(join('catalog', name + '.json'))) throw new Error('ROUTE_ICU_UNAVAILABLE')
      append({ kind: 'catalog', name }, name, 'ICU · 试用中间值')
    }
  }
  if (sources.length > 16) throw new Error('ROUTE_SOURCES')
  const policy = {
    allowWrite: [],
    allowOrigin: [...allowOrigin],
    allowDataset: files,
    allowOperation: opts.candidate,
    allowIcu: !!only.length,
    only,
    confirmRead: true,
    confirmSamples: true,
    confirmHandoffs: true,
    keepExamples: !!opts.keepExamples,
    suggestKeys: demo || !!opts.suggestKeys,
  }
  let published,
    complete = false
  const train = async (raw) => {
    if (complete) throw new Error('LABELS_PUBLISHED')
    const parsed = form.safeParse(raw)
    if (!parsed.success) throw new Error('DISCOVER_FIELDS')
    const { name, input, output, rows } = parsed.data
    const request = {
      version: 1,
      name,
      sources,
      examples: rows.map((r) => ({ input: { [input]: r.key }, output: { [output]: r.value } })),
    }
    const report = await discoverFrom(request, join(root, 'catalog'), join(root, 'bundle'), policy)
    if (report.status === 'ambiguous')
      return {
        ambiguous: true,
        count: report.candidates.length,
        key: report.recommendation?.input,
        choices: report.candidates.slice(0, 4).map((r) =>
          r.map((edge) => {
            const title = labels[edge.source - 1].title
            const repeated = report.candidates.some(
              (other) =>
                other !== r &&
                other.every((p, i) => labels[p.source - 1].title === labels[r[i].source - 1].title),
            )
            if (!repeated) return title
            const identity =
              edge.operation ?? (edge.table ? '表 ' + edge.table : '来源 ' + edge.source)
            return title + ' [' + identity + ' · ' + edge.key + '→' + edge.column + ']'
          }),
        ),
      }
    complete = true
    const service = (await read('bundle/mcp.json')).mcpServers.any2mcp
    published = { report, name, input, output, service }
    return {
      name,
      input,
      output,
      passed: report.verification.passed,
      pin: report.pin,
      ...report.discovery,
    }
  }
  const ask = async (key) => {
    if (!published || typeof key !== 'string' || !key || key.length > 256)
      throw new Error('LABELS_INPUT')
    const { service, name, input, output } = published
    return using(service, async ({ client, request }) => {
      const listed = await client.listTools()
      if (listed.tools.length !== 1 || listed.tools[0].name !== name)
        throw new Error('LABELS_CHANGED')
      const result = await request(name, { [input]: key })
      const value = result.structuredContent?.[output]
      if (result.isError || typeof value !== 'string') throw new Error('LABELS_UNAVAILABLE')
      return { value }
    })
  }
  const initial = demo
    ? hints.examples.map((e) => ({ key: e.input.ticket, value: e.output.hall }))
    : undefined
  return {
    root,
    info: {
      labels,
      demo,
      initial,
      keep: policy.keepExamples,
      suggest: policy.suggestKeys,
      transforms: !!only.length,
    },
    train,
    ask,
    get published() {
      return published
    },
  }
}
export function show(app, action) {
  return withDesk(app, action, new URL('./window.html', import.meta.url))
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opts = new Command()
    .requiredOption('--out <folder>', 'new private workspace')
    .option('--file <snapshot>', 'approve one structured file (repeatable)', add, [])
    .option('--page <url>', 'read a loopback HTML table (repeatable)', add, [])
    .option('--spec <file>', 'read a local OpenAPI JSON document')
    .option('--origin <url>', 'approved loopback API origin')
    .option('--candidate <id>', 'approve an array GET (repeatable)', add, [])
    .option(
      '--icu <name>',
      'allow this ICU tool to try values from any approved source (repeatable)',
      add,
      [],
    )
    .option('--keep-examples', 'save the generated project with handoffs')
    .option(
      '--suggest-keys',
      'allow displaying a source key when an extra example could resolve a tie',
    )
    .option('--installed', 'use a local installed CLI')
    .option('--check', 'headless tests with synthetic data only')
    .parse()
    .opts()
  const app = await workspace(opts)
  console.log('工作目录', app.root)
  if (opts.check) await (await import('./check.mjs')).check(app, show)
  else await show(app)
  if (app.published) console.log('启动配置', join(app.root, 'bundle/mcp.json'))
}
