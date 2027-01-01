import { mkdir, realpath, writeFile, lstat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { regular, hash, jsonFile as load } from '../live/local.js'
import { inspectRegistration } from '../live/sdef.js'
import { parseJson } from '../strict-json.js'
import { VERSION } from '../version.js'
import { catalogSchema, check, digest, learn, lessonSchema, pinSchema } from './contract.js'
import { capture, executable, checkProgram, sessionHome } from './collection.js'
import {
  binarySchema,
  derive,
  draftSchema,
  recipeSchema,
  validateRecipe,
  recipeArguments,
} from './recording.js'
import { readScope } from './scope.js'
import { blankAdapter, demoKit } from './examples.js'

const cli = fileURLToPath(new URL('../cli.js', import.meta.url))
export function config(name: string, ...args: string[]) {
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
export async function createRoot(out: string) {
  await mkdir(dirname(resolve(out)), { recursive: true, mode: 0o700 })
  await mkdir(resolve(out), { mode: 0o700 })
  return realpath(resolve(out))
}

async function workspace(
  root: string,
  target: unknown,
  kit: { catalog: unknown; lesson: unknown },
) {
  await save(join(root, 'target.json'), target)
  await save(join(root, 'catalog.json'), kit.catalog)
  await save(join(root, 'lesson.json'), kit.lesson)
  const author = join(root, 'author.json')
  await save(author, config('author', 'author', root))
  return author
}

// First give an agent the owner's choice of program and a bounded, reviewed
// help excerpt. Neither inspecting a program nor drafting a recipe launches it.
const program = z.strictObject({
  executable: recipeSchema.shape.executable,
  binary: binarySchema,
  guide: z
    .string()
    .max(16384)
    .regex(/^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f\p{Cf}]*$/u)
    .optional(),
})
export async function inspectProgram(path: string, out: string, guide?: string) {
  const target = { executable: resolve(path) }
  const selected = program.parse({
    ...target,
    binary: await executable(target),
    ...(guide
      ? {
          // Render control characters in reviewed help as text. Do not interpret terminal output.
          guide: new TextDecoder('utf-8', { fatal: true })
            .decode(await regular(guide, 16384))
            .replace(
              /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\p{Cf}]/gu,
              (c) => '\\u{' + c.codePointAt(0)!.toString(16) + '}',
            ),
        }
      : {}),
  })
  const root = await createRoot(out)
  const pin = digest([VERSION, root, selected])
  await save(join(root, 'program.json'), selected)
  const author = join(root, 'author.json')
  await save(author, config('author', 'author', root, '--program', pin))
  return { root, pin, author, binary: selected.binary, executed: false }
}
export async function openProgram(directory: string, pin: string) {
  const root = await realpath(resolve(directory))
  const selected = program.parse(await load(join(root, 'program.json')))
  check(
    digest([VERSION, root, selected]) === pin && same(await executable(selected), selected.binary),
    'CHANGED',
  )
  return { root, selected }
}
export async function draft(directory: string, pin: string, raw: unknown) {
  const { root, selected } = await openProgram(directory, pin)
  const recipe = validateRecipe({ ...draftSchema.parse(raw), executable: selected.executable })
  const scope = readScope(recipe)
  const file = join(root, 'recipe-' + digest(recipe) + '.json')
  if (await existing(file)) check(same(await load(file), recipe), 'CHANGED')
  else await save(file, recipe)
  return {
    file,
    executed: false,
    proposedTools: {
      append: recipe.action.id,
      lookup: recipe.lookup?.name ?? null,
      edit: recipe.edit?.name ?? null,
    },
    argv: recipeArguments(recipe),
    ...(scope && { scope }),
    writes: recipe.examples.length + (recipe.edit?.examples.length ?? 0),
  }
}

// Only the owner's local CLI can approve a program or run the reviewed trials.
export async function record(
  source: string,
  out: string,
  options: {
    approve?: string
    confirmTrials?: boolean
    confirmLookup?: boolean
    pinFile?: string
    pinInputs?: string
    prepareHome?: boolean
  },
) {
  const recipe = validateRecipe(await load(source))
  const binary = await executable(recipe, options.pinFile, options.pinInputs)
  const scope = readScope(recipe)
  const preview = options.approve === undefined && !options.confirmTrials && !options.confirmLookup
  async function fresh() {
    const root = await createRoot(out)
    await mkdir(join(root, 'state'), { mode: 0o700 })
    return root
  }
  if (options.prepareHome)
    binary.home = await sessionHome(preview ? await fresh() : await realpath(resolve(out)))
  binarySchema.parse(binary)
  const review = {
    engine: VERSION,
    out: resolve(out),
    binary,
    recipe,
    ...(scope && { scope }),
    ...((recipe.timeWindow || recipe.fileDirectory) && { argv: recipeArguments(recipe) }),
  }
  const approval = digest(review)
  if (preview) {
    if (binary.home) await save(join(dirname(binary.home.path), 'prepared.json'), { approval })
    return {
      approval,
      ...review,
      writes: recipe.examples.length + (recipe.edit?.examples.length ?? 0),
      executed: false,
    }
  }
  check(options.approve === approval && options.confirmTrials, 'APPROVAL')
  check(Boolean(recipe.lookup) === Boolean(options.confirmLookup), 'LOOKUP_APPROVAL')
  const root = binary.home ? dirname(binary.home.path) : await fresh()
  if (binary.home) {
    check(same(await load(join(root, 'prepared.json')), { approval }), 'APPROVAL')
    // Claim exactly once, even if the process stops mid-trial.
    await save(join(root, 'started.json'), { approval })
  }
  const learned = await capture(root, recipe, binary)
  await save(join(root, 'recording.json'), learned.record)
  const author = await workspace(root, null, learned)
  return { root, author, approval, executed: true, evidence: learned.evidence }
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
  const root = await createRoot(out)
  await writeFile(join(root, 'adapter.mjs'), kit.adapter, { flag: 'wx', mode: 0o600 })
  const author = await workspace(root, target, kit)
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
  const recording = join(root, 'recording.json')
  const code = join(root, 'adapter.mjs')
  const captured = await existing(recording)
  check(captured !== (await existing(code)), 'ADAPTER')
  const module = await regular(captured ? recording : code, captured ? 512 * 1024 : 128 * 1024)
  const learned = captured ? derive(parseJson(module)) : undefined
  if (learned) {
    check(target === null && same(catalog, learned.catalog), 'CHANGED')
    await checkProgram(root, learned.record.recipe, learned.record.binary)
  }
  const adapter = hash(module)
  const source = digest([
    VERSION,
    root,
    target,
    catalog,
    adapter,
    captured ? 'collection' : 'module',
  ])
  return { root, catalog, target, source, adapter, module, learned }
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
  const plans = learn(s.catalog, lesson, s.learned?.evidence.scope)
  const pin = digest([s.source, lesson, plans])
  const r = s.learned?.record.recipe
  check(!lesson.include || r?.lookup, 'LOOKUP')
  check(lesson.include !== 'lookup_and_edit' || r?.edit, 'EDIT')
  const lookup = lesson.include ? r?.lookup : undefined
  const edit = lesson.include === 'lookup_and_edit' ? r?.edit : undefined
  const names = [
    ...plans.map((p) => p.name),
    ...(r?.lookup ? [r.lookup.name] : []),
    ...(r?.edit ? [r.edit.name] : []),
  ].map((n) => n.toLowerCase())
  check(new Set(names).size === names.length, 'TOOL')
  return {
    lesson,
    plans,
    pin,
    ...(lookup && { lookup }),
    ...(edit && { edit: { name: edit.name, description: edit.description, field: edit.field } }),
  }
}
function service(root: string, pin: string) {
  return join(root, 'service-' + pinSchema.parse(pin))
}
export async function publish(s: Snapshot, raw: unknown) {
  const { lesson, plans, pin, ...extra } = plan(s, raw)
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
    ...extra,
    ...(s.learned && { recording: s.learned.evidence }),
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
  return { pin, config: path, plans, ...extra }
}
export async function openService(directory: string, pin: string) {
  const s = await snapshot(directory)
  const dir = service(s.root, pin)
  check((await realpath(dir)) === dir, 'PATH')
  const result = plan(s, await load(join(dir, 'lesson.json')))
  check(result.pin === pin, 'CHANGED')
  return { ...s, pin, plans: result.plans, lookup: result.lookup, edit: result.edit }
}
export type Service = Awaited<ReturnType<typeof openService>>
