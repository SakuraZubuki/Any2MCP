import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { commands, using } from '../walkthrough/support.mjs'

// The automated exercise is only permitted to run this exact dependency.
const lodashDigest = 'f5465f55566bf544aad0a31c6135889ca1ed81eea8f53ec61c6cbe86926f07cf'
const menu = ['kebabCase', 'camelCase', 'snakeCase', 'startCase', 'upperCase', 'lowerCase']
const local = (path) => fileURLToPath(new URL(path, import.meta.url))
const input = z
  .string()
  .min(1)
  .max(1024)
  .refine((v) => !v.includes('\0') && Buffer.from(v).toString('utf8') === v)
function explain(e) {
  const code = String(e.stderr ?? e.message)
  if (code.includes('HOLDOUT_FAILED')) return '独立验收未通过。请检查新输入和预期结果，修改后再试。'
  if (/DESK_LITERAL|JSDOC_INPUT/.test(code))
    return '数值须在正负十万以内，最多六位小数。布尔值用 true 或 false。'
  if (/JSDOC_(PIN|CHANGED|SOURCE)|DESK_CHANGED/.test(code))
    return '程序或版本已变化，请重新审阅后使用新目录。'
  if (/JSDOC_(PLAN|CHECK|HOLDOUT)/.test(code)) return '请使用未在文档中出现过的新输入，并核对类型。'
  if (/JSDOC_(EXAMPLE|TRAINING|REPLAY)/.test(code)) return '实际函数没有复现文档示例，无法验证。'
  return '未能完成验证。请检查可信程序、示范和本机安装。'
}
function verify(value) {
  if (!value) throw new Error('DESK_VERIFY')
}

export async function session(opts) {
  const bundled = opts.module === undefined
  if (opts.check && !bundled) throw new Error('JSDOC_DESK_CHECK 自动验收仅使用固定版本的 Lodash。')
  const file = bundled ? local('../../node_modules/lodash/lodash.js') : resolve(opts.module)
  const runtime = opts.installed ? resolve('node_modules/any2mcp/dist') : local('../../dist')
  const backend = (path) => import(pathToFileURL(join(runtime, path)).href)
  const { identifier } = await backend('primitives.js')
  const { decode } = await backend('jsdoc/contract.js')
  const { checkSource } = await backend('jsdoc/engine.js')
  function literal(type, value) {
    const parsed = decode(type, value)
    if (parsed === undefined) throw new Error('DESK_LITERAL')
    return parsed
  }
  const { loadTools } = await backend('capability.js')
  const { catalogPin } = await backend('team/contract.js')
  const { transportOptions } = await backend('client.js')
  const out = resolve(opts.out)
  await mkdir(dirname(out), { recursive: true, mode: 0o700 })
  await mkdir(out, { mode: 0o700 })
  const root = await realpath(out)
  const { run, save } = commands(root, opts.installed)
  const inspect = async () => {
    const report = await run('inspect-jsdoc', file, '--show-examples')
    verify(report.authorization === 'none' && Array.isArray(report.groups))
    return report
  }
  let report
  try {
    report = await inspect()
  } catch {
    throw new Error('JSDOC_DESK_SOURCE 静态读取失败。请检查源码和安装版本。')
  }
  const { sourceDigest, blocks, examples } = report
  if (bundled && sourceDigest !== lodashDigest)
    throw new Error('JSDOC_DESK_VERSION 请核对源码目录中固定的 Lodash 4.18.1 版本。')
  const groups = bundled
    ? menu
        .map((method) =>
          report.groups.find(
            (g) => g.method === method && same(g.types, ['string']) && g.result === 'string',
          ),
        )
        .filter(Boolean)
    : report.groups
  if (!groups.length || (bundled && groups.length !== menu.length))
    throw new Error('JSDOC_DESK_GROUPS 未找到所需的可用文档示例。')
  const unchanged = async () => {
    await checkSource({ file, sourceDigest })
  }
  const request = z.strictObject({
    approved: z.literal(true),
    sourceDigest: z.literal(sourceDigest),
    name: identifier,
    group: z.string().refine((v) => groups.some((g) => g.id === v)),
    args: z.array(input).min(1).max(3),
    expected: input,
  })
  const bundle = join(root, 'bundle')
  const tools = join(bundle, 'tools')
  let published,
    busy = false
  async function learn({ name, group, args, expected }) {
    const selected = groups.find((g) => g.id === group)
    const { types, method, result } = selected
    verify(args.length === types.length)
    const check = {
      args: args.map((v, i) => literal(types[i], v)),
      expected: literal(result, expected),
    }
    if (selected.rows.some((row) => same(row.args, check.args)))
      return { error: '这个输入已在文档中出现。请换一组新值进行独立验收。' }
    await unchanged()
    const lesson = await mkdtemp(join(root, '.lesson-'))
    try {
      const plan = join(lesson, 'plan.json')
      const candidate = join(lesson, 'tools')
      await writeFile(
        plan,
        JSON.stringify({ version: 1, tools: [{ name, group, checks: [check] }] }),
        { flag: 'wx', mode: 0o600 },
      )
      const learned = await run(
        'learn-jsdoc',
        file,
        '--plan',
        plan,
        '--pin',
        sourceDigest,
        '--confirm-jsdoc',
        '--tools',
        candidate,
        '--allow-export',
        method,
      )
      await unchanged()
      verify(
        learned.sourceDigest === sourceDigest &&
          learned.authorization === 'none' &&
          learned.verified === 1 &&
          learned.tools.length === 1,
      )
      const [item] = learned.tools
      verify(
        item.name === name &&
          item.method === method &&
          item.training === selected.rows.length &&
          item.heldOut === 1,
      )
      const manifests = await loadTools(candidate)
      const tool = manifests[0]
      const c = tool.contract
      verify(
        manifests.length === 1 &&
          tool.name === name &&
          c.provider === 'jsdoc' &&
          c.sourceDigest === sourceDigest &&
          c.method === method &&
          c.group === group &&
          same(c.types, types) &&
          c.result === result &&
          same(c.lines, selected.lines) &&
          same(c.answerLines, selected.answerLines) &&
          c.training === item.training &&
          c.heldOut === item.heldOut &&
          same(
            c.inputs.map((v) => v.name),
            types.map((_, i) => 'arg' + (i + 1)),
          ),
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
        '--allow-jsdoc',
        file,
        '--allow-export',
        method,
        '--only',
        name,
      )
      const expectedConfig = transportOptions(tools, {
        pin,
        allowOrigin: [],
        allowWrite: [],
        allowJsdoc: [file],
        allowExport: [method],
        only: [name],
      })
      verify(same(cfg, JSON.parse(JSON.stringify({ mcpServers: { any2mcp: expectedConfig } }))))
      await unchanged()
      await save('bundle/mcp.json', cfg)
      const proof = { name, method, pin, training: c.training, heldOut: c.heldOut, lines: c.lines }
      published = { proof, config: cfg.mcpServers.any2mcp, types, result }
      return proof
    } finally {
      await rm(lesson, { recursive: true, force: true })
    }
  }
  async function train(raw) {
    const req = request.safeParse(raw)
    if (!req.success || busy || published) return { error: '请核对授权、工具名、参数和预期结果。' }
    busy = true
    try {
      return await learn(req.data)
    } catch (e) {
      return { error: explain(e) }
    } finally {
      busy = false
    }
  }
  async function ask(raw) {
    if (!published || busy) return { error: '请先完成验收。' }
    const { config, types, result, proof } = published
    const names = types.map((_, i) => 'arg' + (i + 1))
    const req = z.strictObject(Object.fromEntries(names.map((v) => [v, input]))).safeParse(raw)
    if (!req.success) return { error: '请按要求填写全部参数。' }
    busy = true
    try {
      const args = Object.fromEntries(
        names.map((k, i) => [k, String(literal(types[i], req.data[k]))]),
      )
      await unchanged()
      const answer = await using(config, async ({ client, call }) => {
        const list = await client.listTools()
        verify(
          !list.nextCursor &&
            list.tools.length === 1 &&
            list.tools[0].name === proof.name &&
            list.tools[0].annotations?.readOnlyHint,
        )
        return z.strictObject({ result: input }).parse(await call(proof.name, args))
      })
      literal(result, answer.result)
      await unchanged()
      return answer
    } catch (e) {
      return { error: explain(e) }
    } finally {
      busy = false
    }
  }
  return {
    root,
    info: { sourceDigest, blocks, examples, groups, bundled, file: basename(file) },
    train,
    ask,
    get published() {
      return published
    },
  }
}
