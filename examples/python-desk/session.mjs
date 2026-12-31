import { constants } from 'node:fs'
import { mkdir, mkdtemp, open, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { commands, using } from '../walkthrough/support.mjs'

// Headless acceptance may only run the exact reviewed, bundled fixture.
const posterDigest = 'c477ee1ac9f216f05815bc9ec92e6b2a4937433252401dc604ecc9d8d355283d'
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const local = (path) => fileURLToPath(new URL(path, import.meta.url))
const cell = z.string().min(1).max(4096)
const equalKeys = (a, b) => same(Object.keys(a).sort(), [...b].sort())
async function readProgram(file, expected) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size < 1 || stat.size > 65536)
      throw new Error('PY_DESK_SIZE 只能预览小型 Python 源文件。')
    const bytes = Buffer.alloc(stat.size + 1)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    const source = bytes.subarray(0, bytesRead)
    if (bytesRead !== stat.size || digest(source) !== expected)
      throw new Error('PY_DESK_CHANGED 程序已更改，请重新审阅。')
    return new TextDecoder('utf-8', { fatal: true }).decode(source)
  } finally {
    await handle.close()
  }
}
function verify(ok) {
  if (!ok) throw new Error('PY_DESK_INVALID')
}
function failure(e) {
  const code = String(e.stderr ?? e.message)
  if (code.includes('PYTHON_AMBIGUOUS'))
    return {
      ambiguous: true,
      error: '多种算法或参数顺序都符合训练行。请增加一条能区分它们的示范。',
    }
  if (code.includes('PYTHON_HOLDOUT'))
    return { error: '独立验收未通过。请核对末行的输入和预期答案。' }
  if (code.includes('PYTHON_NO_MATCH'))
    return { error: '没有找到匹配的函数和返回值。请核对示范或选择其他函数。' }
  if (/CHANGED|MISMATCH/.test(code))
    return { error: '程序或运行环境有变动，请重新审阅并在新目录中开始。' }
  if (/VARIATION|EXAMPLES/.test(code))
    return { error: '每个输入和答案列在训练行中都要有变化。请检查数字、文本或布尔值格式。' }
  if (code.includes('PYTHON_FAILED'))
    return { error: '本机函数未能完成计算。请检查参数类型、范围和程序是否受支持。' }
  return { error: '未能验证，请核对示范、程序及本机安装。' }
}

export async function session(opts) {
  const synthetic = opts.module === undefined
  if (opts.check && !synthetic)
    throw new Error('PY_DESK_CHECK 自动验收仅使用内置示例，不能指定自有程序。')
  const runtime = opts.installed ? resolve('node_modules/any2mcp/dist') : local('../../dist')
  const backend = (path) => import(pathToFileURL(join(runtime, path)).href)
  const { identifier } = await backend('primitives.js')
  const { loadTools } = await backend('capability.js')
  const { catalogPin } = await backend('team/contract.js')
  const { transportOptions } = await backend('client.js')
  const out = resolve(opts.out)
  await mkdir(dirname(out), { recursive: true, mode: 0o700 })
  await mkdir(out, { mode: 0o700 })
  const root = await realpath(out)
  const { run, save } = commands(root, opts.installed)
  const file = synthetic ? join(root, 'poster.py') : resolve(opts.module)
  if (synthetic)
    await writeFile(file, await readProgram(local('poster.py'), posterDigest), {
      flag: 'wx',
      mode: 0o600,
    })
  const inspect = async () => {
    const result = await run('inspect-python', file)
    verify(
      result.authorization === 'none' &&
        Array.isArray(result.methods) &&
        (!synthetic || result.sourceDigest === posterDigest),
    )
    return result
  }
  let inspected
  try {
    inspected = await inspect()
  } catch {
    throw new Error('PY_DESK_INSPECT 静态检查失败。请核对本机 Python 和受支持的纯计算程序。')
  }
  const { sourceDigest, version, methods } = inspected
  if (!methods.length) throw new Error('PY_DESK_METHODS 未找到受支持的公开函数。')
  const source = await readProgram(file, sourceDigest)
  const unchanged = async () => {
    if (!same(await inspect().catch(() => null), inspected)) throw new Error('PY_DESK_CHANGED')
  }
  const bundle = join(root, 'bundle')
  const tools = join(bundle, 'tools')
  const row = z.record(identifier, cell)
  const request = z.strictObject({
    approved: z.literal(true),
    sourceDigest: z.literal(sourceDigest),
    name: identifier,
    candidates: z
      .array(z.string().refine((v) => methods.some((m) => m.name === v)))
      .min(1)
      .max(Math.min(8, methods.length))
      .refine((v) => new Set(v).size === v.length),
    examples: z
      .array(z.strictObject({ input: row, output: row }))
      .min(3)
      .max(12),
  })
  let published,
    busy = false
  async function learn({ name, candidates, examples }) {
    const inputs = Object.keys(examples[0].input)
    const outputs = Object.keys(examples[0].output)
    if (
      inputs.length < 1 ||
      inputs.length > 3 ||
      outputs.length < 1 ||
      outputs.length > 4 ||
      candidates.some(
        (v) => methods.find((m) => m.name === v).parameters.length !== inputs.length,
      ) ||
      examples.some((e) => !equalKeys(e.input, inputs) || !equalKeys(e.output, outputs))
    )
      return { error: '输入列数应与候选函数的参数个数相同，请使用统一的列名。' }
    const training = examples.slice(0, -1)
    if (
      [
        ['input', inputs],
        ['output', outputs],
      ].some(([side, keys]) =>
        keys.some((key) => new Set(training.map((e) => e[side][key])).size < 2),
      )
    )
      return { error: '每列至少需要两个不同的训练值。验收行不参与学习。' }
    await unchanged()
    const lesson = await mkdtemp(join(root, '.lesson-'))
    try {
      const sample = join(lesson, 'examples.json')
      const candidate = join(lesson, 'tools')
      await writeFile(sample, JSON.stringify(examples), { flag: 'wx', mode: 0o600 })
      const result = await run(
        'learn-python',
        file,
        ...candidates.flatMap((v) => ['--candidate', v]),
        '--expect-source',
        sourceDigest,
        '--confirm-python',
        '--name',
        name,
        '--examples',
        sample,
        '--tools',
        candidate,
      )
      await unchanged()
      const { method, parameters, fields } = result
      verify(
        result.name === name &&
          result.authorization === 'none' &&
          candidates.includes(method) &&
          result.sourceDigest === sourceDigest &&
          result.training === training.length &&
          result.heldOut === 1 &&
          result.replayed === 1 &&
          same(
            parameters.map(({ name, type }) => ({ name, type })),
            methods.find((m) => m.name === method).parameters,
          ) &&
          same(parameters.map((p) => p.alias).sort(), inputs.sort()) &&
          same(fields.map((f) => f.alias).sort(), outputs.sort()),
      )
      const manifests = await loadTools(candidate)
      const tool = manifests[0]
      verify(
        manifests.length === 1 &&
          tool.name === name &&
          tool.evidence.fingerprint === result.fingerprint &&
          tool.contract.provider === 'python' &&
          tool.contract.source === 'module' &&
          tool.contract.programDigest === inspected.programDigest &&
          tool.contract.bridgeDigest === inspected.bridgeDigest &&
          same(tool.contract.reviewed, [...candidates].sort()) &&
          tool.contract.sourceDigest === sourceDigest &&
          tool.contract.method === method &&
          same(tool.contract.parameters, parameters) &&
          same(tool.contract.fields, fields),
      )
      const pin = catalogPin(manifests)
      await mkdir(bundle, { mode: 0o700 })
      await rename(candidate, tools)
      const cfg = await run(
        'config',
        '--tools',
        tools,
        '--pin',
        pin,
        '--only',
        name,
        '--allow-python',
        file,
        '--allow-function',
        name,
      )
      const expected = transportOptions(tools, {
        only: [name],
        pin,
        allowOrigin: [],
        allowWrite: [],
        allowPython: [file],
        allowFunction: [name],
      })
      verify(same(cfg, JSON.parse(JSON.stringify({ mcpServers: { any2mcp: expected } }))))
      await unchanged()
      await save('bundle/mcp.json', cfg)
      published = {
        name,
        pin,
        config: cfg.mcpServers.any2mcp,
        inputs,
        outputs,
        method,
        parameters,
        fields,
        training: result.training,
        heldOut: result.heldOut,
        candidates: result.candidates,
      }
      return {
        name,
        pin,
        method,
        parameters,
        fields,
        training: result.training,
        heldOut: result.heldOut,
        candidates: result.candidates,
      }
    } finally {
      await rm(lesson, { recursive: true, force: true })
    }
  }
  async function train(raw) {
    const req = request.safeParse(raw)
    if (!req.success || busy || published)
      return { error: '请确认已审阅程序和所选函数，核对命名及示范。' }
    busy = true
    try {
      return await learn(req.data)
    } catch (e) {
      return failure(e)
    } finally {
      busy = false
    }
  }
  async function ask(raw) {
    const req = row.safeParse(raw)
    if (!req.success || !published || busy || !equalKeys(req.data, published.inputs))
      return { error: '请先完成教学并填写全部参数。' }
    busy = true
    try {
      await unchanged()
      const { name, config, outputs } = published
      const result = await using(config, async ({ client, call }) => {
        const list = await client.listTools()
        verify(
          !list.nextCursor &&
            list.tools.length === 1 &&
            list.tools[0].name === name &&
            list.tools[0].annotations?.readOnlyHint,
        )
        return row.parse(await call(name, req.data))
      })
      verify(equalKeys(result, outputs))
      await unchanged()
      return { result }
    } catch (e) {
      return failure(e)
    } finally {
      busy = false
    }
  }
  return {
    root,
    info: { synthetic, file: basename(file), sourceDigest, source, version, methods },
    train,
    ask,
    get published() {
      return published
    },
  }
}
