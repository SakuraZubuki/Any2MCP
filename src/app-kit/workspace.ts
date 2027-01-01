import { mkdir, realpath, writeFile, lstat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { regular, hash, jsonFile as load } from '../live/local.js'
import { inspectRegistration } from '../live/sdef.js'
import { VERSION } from '../version.js'
import { catalogSchema, check, digest, learn, lessonSchema, pinSchema } from './contract.js'
import { blankAdapter, demoKit } from './examples.js'

const cli = fileURLToPath(new URL('../cli.js', import.meta.url))
function config(name: string, ...args: string[]) {
  return { mcpServers: { [name]: { command: process.execPath, args: [cli, 'app-kit', ...args] } } }
}
const absent = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
export { load }
export const save = (file: string, data: unknown) =>
  writeFile(file, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600, flush: true })
export async function existing(path: string) {
  try {
    const info = await lstat(path)
    check(info.isFile() && info.nlink === 1, 'FILE')
    return true
  } catch (e) {
    if (absent(e)) return false
    throw e
  }
}
export async function init(out: string, options: { app?: string; demo?: boolean }) {
  check(!(options.app && options.demo), 'SOURCE')
  const file = options.app ? await realpath(resolve(options.app)) : undefined
  const target = file ? { file, ...(await inspectRegistration(file)) } : null
  const kit = options.demo
    ? demoKit()
    : {
        catalog: { app: target?.bundle ?? 'MyApp', revision: target?.version ?? '1', actions: [] },
        lesson: { tools: [] },
        adapter: blankAdapter,
      }
  await mkdir(dirname(resolve(out)), { recursive: true, mode: 0o700 })
  await mkdir(resolve(out), { mode: 0o700 })
  const root = await realpath(resolve(out))
  await save(join(root, 'target.json'), target)
  await save(join(root, 'catalog.json'), kit.catalog)
  await save(join(root, 'lesson.json'), kit.lesson)
  await writeFile(join(root, 'adapter.mjs'), kit.adapter, { flag: 'wx', mode: 0o600 })
  const author = join(root, 'author.json')
  await save(author, config('author', 'author', root))
  return { root, author, target, actions: kit.catalog.actions.length, verified: [] }
}
export async function snapshot(directory: string) {
  const root = await realpath(resolve(directory))
  const target = await load(join(root, 'target.json'))
  if (target !== null) {
    const { file } = z.object({ file: z.string().min(1).max(4096) }).parse(target)
    check(same(target, { file, ...(await inspectRegistration(file)) }), 'APP_CHANGED')
  }
  const catalog = catalogSchema.parse(await load(join(root, 'catalog.json')))
  const module = await regular(join(root, 'adapter.mjs'), 128 * 1024)
  const adapter = hash(module)
  const source = digest([VERSION, root, target, catalog, adapter])
  return { root, catalog, target, source, adapter, module }
}
export type Snapshot = Awaited<ReturnType<typeof snapshot>>
export function plan(s: Snapshot, raw: unknown) {
  const lesson = lessonSchema.parse(raw)
  for (const tool of lesson.tools)
    tool.inputs = tool.inputs.map((row) =>
      Object.fromEntries(
        Object.keys(row)
          .sort()
          .map((k) => [k, row[k]!]),
      ),
    )
  const plans = learn(s.catalog, lesson)
  const pin = digest([s.source, lesson, plans])
  return { lesson, plans, pin }
}
function service(root: string, pin: string) {
  return join(root, 'service-' + pinSchema.parse(pin))
}
export async function publish(s: Snapshot, raw: unknown) {
  const { lesson, plans, pin } = plan(s, raw)
  check((await snapshot(s.root)).source === s.source, 'CHANGED')
  const dir = service(s.root, pin)
  const path = join(dir, 'mcp.json')
  const expected = config('app', 'serve', s.root, '--pin', pin)
  const evidence = {
    engine: VERSION,
    app: s.catalog.app,
    revision: s.catalog.revision,
    source: s.source,
    adapter: s.adapter,
    pin,
    plans,
    verified: [],
  }
  const report = join(dir, 'report.json')
  const created = await mkdir(dir, { mode: 0o700 }).then(
    () => true,
    (e) => {
      if (e.code === 'EEXIST') return false
      throw e
    },
  )
  if (created) {
    await save(join(dir, 'lesson.json'), lesson)
    await save(report, evidence)
    await save(path, expected)
  } else {
    await openService(s.root, pin)
    check(same(await load(path), expected) && same(await load(report), evidence), 'CONFIG_CHANGED')
  }
  return { pin, config: path, plans }
}
export async function openService(directory: string, pin: string) {
  const s = await snapshot(directory)
  const dir = service(s.root, pin)
  check((await realpath(dir)) === dir, 'PATH')
  const result = plan(s, await load(join(dir, 'lesson.json')))
  check(result.pin === pin, 'CHANGED')
  return { ...s, pin, plans: result.plans }
}
export type Service = Awaited<ReturnType<typeof openService>>
