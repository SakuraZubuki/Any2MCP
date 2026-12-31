import { readFile, lstat, writeFile, realpath, mkdir, copyFile } from 'node:fs/promises'
import { join, resolve, dirname, basename } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { z } from 'zod'
import { using } from '../walkthrough/support.mjs'
import { startStore, data, document, candidates } from './store.mjs'
import { identifier, localOrigin } from '../../dist/primitives.js'
import { parseJson } from '../../dist/strict-json.js'

const str = z.string().max(4096)
const lessonInput = z.strictObject({
  name: identifier,
  input: identifier,
  output: identifier,
  rows: z
    .array(z.strictObject({ key: str, value: str, via: str.optional() }))
    .min(4)
    .max(9),
})
const asset = (f) => fileURLToPath(new URL(f, import.meta.url))
export function demoOptions(mode) {
  return {
    name: mode === 'lookup' ? 'product_field' : 'print_label',
    input: 'sku',
    output: mode === 'lookup' ? 'field' : 'label',
    rows: data.slice(0, 4).map(([key, raw, value], i) => ({
      key,
      value: mode === 'editor' ? value : mode === 'vim' ? raw.toUpperCase() : raw,
      ...(mode !== 'lookup' && i < 3 ? { via: raw } : {}),
    })),
  }
}
function build(raw, routes, mode) {
  const parsed = lessonInput.safeParse(raw)
  if (!parsed.success) throw new Error('LESSON_FIELDS')
  const { name, input, output, rows } = parsed.data
  if (rows.some((r, i) => (r.via !== undefined) !== (i !== rows.length - 1 && mode !== 'lookup')))
    throw new Error('LESSON_BOUNDARIES')
  return {
    version: 1,
    name,
    routes,
    examples: rows.map((row) => ({
      input: { [input]: row.key },
      output: { [output]: row.value },
      ...(row.via === undefined ? {} : { via: [row.via] }),
    })),
  }
}

// All source paths, grants and options are fixed by the launching user. Web
// content can supply field names and observations, never a command or a route.
export async function session(opts) {
  const demo = !(opts.file || opts.page || opts.spec)
  if (
    (opts.check && !demo) ||
    !!opts.spec !== !!opts.origin ||
    !!opts.spec !== !!opts.candidate?.length ||
    (opts.withEditor && opts.withVim)
  )
    throw new Error('LABELS_OPTIONS')
  const mode = opts.withEditor ? 'editor' : opts.withVim ? 'vim' : 'lookup'
  const installation = opts.installed
    ? resolve('node_modules/any2mcp/dist')
    : resolve(asset('../../dist'))
  const load = (p) => import(pathToFileURL(join(installation, p + '.js')).href)
  const { generateProjects } = await load('generate/index')
  const { compileLesson } = await load('generate/lesson')
  const { transportOptions } = await load('client')
  const { snapshot } = await load('dataset/reader')
  const folder = resolve(opts.out)
  await mkdir(dirname(folder), { recursive: true, mode: 0o700 })
  await mkdir(folder, { mode: 0o700 })
  const root = await realpath(folder)
  const bundle = join(root, 'bundle')
  const save = (name, obj) =>
    writeFile(join(root, name), JSON.stringify(obj, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
  const filename = demo ? join(root, 'stock.csv') : opts.file && resolve(opts.file)
  if (demo) await copyFile(asset('stock.csv'), filename)
  const snapshotId = filename ? (await snapshot(filename)).source.sourceDigest : undefined
  const server = demo && mode !== 'editor' ? await startStore() : undefined
  try {
    const page = server ? server.origin + '/page' : opts.page
    if (opts.spec) {
      const stat = await lstat(opts.spec)
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error('LABELS_DOCUMENT')
    }
    const spec = server ? document : opts.spec && parseJson(await readFile(opts.spec))
    if (opts.spec && !spec) throw new Error('LABELS_DOCUMENT')
    const origin = server?.origin ?? opts.origin
    const approved = server ? candidates : opts.candidate
    const routes = [],
      sources = []
    if (filename) {
      sources.push({ type: '数据文件', label: basename(filename) })
      routes.push([{ kind: 'dataset', snapshot: snapshotId }])
    }
    if (page) {
      const url = new URL(page)
      if (!localOrigin.safeParse(url.origin).success || page !== url.origin + url.pathname)
        throw new Error('LABELS_ORIGIN')
      sources.push({ type: '网页表格', label: page })
      routes.push([{ kind: 'table', url: page }])
    }
    if (spec) {
      if (!localOrigin.safeParse(origin).success) throw new Error('LABELS_ORIGIN')
      sources.push({ type: 'OpenAPI', label: origin + ' · ' + approved.join(', ') })
      routes.push([{ kind: 'spec', origin, document: spec, candidates: approved }])
    }
    if (!routes.length) throw new Error('LABELS_OPTIONS')
    if (mode !== 'lookup') for (const route of routes) route.push({ kind: mode, maxSteps: 2 })
    const grants = {
      allowOrigin: [...new Set([page && new URL(page).origin, origin].filter(Boolean))],
      allowWrite: [],
      allowDataset: filename ? [filename] : [],
      allowVim: mode === 'vim',
      allowEditor: mode === 'editor',
    }
    let published,
      completed = false
    const train = async (raw) => {
      if (completed) throw new Error('LABELS_PUBLISHED')
      const lesson = build(raw, routes, mode)
      const { projects, agreeAs } = compileLesson(lesson)
      const report = await generateProjects(projects, join(root, 'unused'), bundle, {
        ...grants,
        confirmRead: true,
        allowOperation: approved,
        confirmSamples: true,
        agreeAs,
      })
      // Once published no failure in preview or export can trigger a second learning run.
      completed = true
      const { name, input, output } = raw
      const reports = report.tasks ?? [report]
      const settings = {
        ...grants,
        pin: report.pin,
        only: [...new Set(reports.flatMap((r) => r.selected.map((t) => t.name)))],
      }
      const live = agreeAs
        ? transportOptions(
            bundle,
            settings,
            projects.map((p) => p.name),
          )
        : transportOptions(join(bundle, 'tools'), {
            ...settings,
            ...(report.mode === 'team'
              ? { team: join(bundle, name + '.json') }
              : { workflow: [join(bundle, name + '.json')] }),
          })
      if (agreeAs) live.args.push('--agree-as', name)
      let exported = live
      if (server) {
        exported = {
          command: process.execPath,
          args: [
            asset('serve.mjs'),
            root,
            new URL(server.origin).port,
            report.pin,
            name,
            mode,
            ...(opts.installed ? [process.cwd()] : []),
          ],
          env: live.env,
        }
      }
      await save('task.json', { mcpServers: { any2mcp_labels: exported } })
      if (opts.keepExamples) await save('lesson.json', lesson)
      published = { name, input, output, live, exported, report }
      return {
        name,
        input,
        output,
        pin: report.pin,
        passed: report.agreement?.verification.passed ?? report.verification.passed,
        routes: reports.map((r) => r.observations),
      }
    }
    const ask = async (key) => {
      if (!published || typeof key !== 'string' || !key || key.length > 256)
        throw new Error('LABELS_INPUT')
      const { live, name, input, output } = published
      return using(live, async ({ client, request }) => {
        const listed = await client.listTools()
        if (listed.tools.length !== 1 || listed.tools[0].name !== name)
          throw new Error('LABELS_CHANGED')
        const result = await request(name, { [input]: key })
        if (result.isError) {
          const reason = result.content?.[0]?.text
          throw new Error(reason === 'AGREEMENT_MISMATCH' ? reason : 'LABELS_UNAVAILABLE')
        }
        const value = result.structuredContent?.[output]
        if (typeof value !== 'string') throw new Error('LABELS_CHANGED')
        return { value }
      })
    }
    return {
      root,
      info: {
        mode,
        demo,
        sources,
        keepExamples: !!opts.keepExamples,
        values: demo ? demoOptions(mode) : undefined,
      },
      server,
      train,
      ask,
      get published() {
        return published
      },
      close: () => server?.close(),
    }
  } catch (error) {
    server?.close()
    throw error
  }
}
