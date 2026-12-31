import { constants } from 'node:fs'
import { mkdir, mkdtemp, open, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { commands, using } from '../walkthrough/support.mjs'
import { writeStage, orders, cases } from './stage.mjs'

function verify(ok) {
  if (!ok) throw new Error('DESK_INVALID')
}
function failure(error) {
  const code = String(error.stderr ?? error.message)
  if (code.includes('SHEET_AMBIGUOUS')) {
    const m =
      /^SHEET_AMBIGUOUS (\d{1,5}) ((?:[A-Za-z][A-Za-z0-9_]{0,62}=[A-P](?:\/[A-P])+(?: |$))+)$/m.exec(
        code.trim(),
      )
    const choices = m
      ? m[2]
          .trim()
          .split(' ')
          .map((key) => {
            const [name, cols] = key.split('=')
            return { name, columns: cols.split('/') }
          })
      : []
    return {
      ambiguous: true,
      count: m ? Number(m[1]) : undefined,
      choices,
      error: '有多种列对应关系能解释示范，尚未发布。请补充能区分它们的结果。',
    }
  }
  if (code.includes('SHEET_HOLDOUT'))
    return { error: '独立验收未通过。请核对最后一行的输入和预期结果。' }
  if (code.includes('SHEET_NO_MATCH'))
    return { error: '没有找到匹配的计算。请核对列数、示范和公式的依赖关系。' }
  if (code.includes('SHEET_EXAMPLES'))
    return { error: '请检查示范，确保输入组合各不相同，训练值有变化。' }
  if (/CHANGED|SHEET_PIN|MISMATCH/.test(code))
    return { error: '模板或计算环境有变化，请重新审阅并在新目录中教学。' }
  if (/RANGE|DIVIDE/.test(code)) return { error: '结果超出范围或除法无效，请检查输入。' }
  return { error: '未能完成计算。请检查输入、原模板和本机 LibreOffice 安装。' }
}
async function readCases(file, parseJson, schema) {
  try {
    const handle = await open(
      resolve(file),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    try {
      const info = await handle.stat()
      verify(info.isFile() && info.size > 0 && info.size <= 512 * 1024)
      const data = Buffer.alloc(info.size + 1)
      const { bytesRead } = await handle.read(data, 0, data.length, 0)
      verify(bytesRead === info.size && (await handle.stat()).ctimeMs === info.ctimeMs)
      return schema.parse(parseJson(data.subarray(0, bytesRead)))
    } finally {
      await handle.close()
    }
  } catch {
    throw new Error('SHEET_DESK_CASES 请检查 JSON 示范的文件、结构、列名和整数字符串。')
  }
}
export async function session(opts) {
  const synthetic = opts.workbook === undefined
  const demo = synthetic && opts.examples === undefined
  if (opts.check && !demo) throw new Error('SHEET_DESK_CHECK 自动验收只允许内置合成工作簿和示范。')
  const runtime = opts.installed
    ? resolve('node_modules/any2mcp/dist')
    : fileURLToPath(new URL('../../dist', import.meta.url))
  const backend = (p) => import(pathToFileURL(join(runtime, p)).href)
  const { identifier } = await backend('primitives.js')
  const { parseJson } = await backend('strict-json.js')
  const { loadTools } = await backend('capability.js')
  const { catalogPin } = await backend('team/contract.js')
  const { transportOptions } = await backend('client.js')
  const { operand, result } = await backend('sheet/formula.js')
  const { loadSheetSources } = await backend('sheet/index.js')
  const rows = z
    .array(
      z.strictObject({
        input: z.record(identifier, operand),
        output: z.record(identifier, result),
      }),
    )
    .min(3)
    .max(8)
    .refine((data) =>
      ['input', 'output'].every((side) => {
        const keys = Object.keys(data[0][side]).sort()
        return (
          keys.length >= 1 &&
          keys.length <= (side === 'input' ? 4 : 3) &&
          data.every((row) => same(Object.keys(row[side]).sort(), keys))
        )
      }),
    )
  const initial =
    opts.examples !== undefined
      ? await readCases(opts.examples, parseJson, rows)
      : demo
        ? orders
        : null
  const out = resolve(opts.out)
  await mkdir(dirname(out), { recursive: true, mode: 0o700 })
  await mkdir(out, { mode: 0o700 })
  const root = await realpath(out)
  const { run, save } = commands(root, opts.installed)
  const workbook = synthetic ? join(root, 'stage.xlsx') : resolve(opts.workbook)
  if (synthetic) await writeStage(workbook)
  let inspected
  try {
    inspected = await run('inspect-sheet', workbook, '--show-examples')
    verify(
      inspected.authorization === 'none' &&
        Array.isArray(inspected.columns) &&
        /^[a-f0-9]{64}$/.test(inspected.sourceDigest),
    )
  } catch {
    throw new Error('SHEET_DESK_TEMPLATE 无法读取计算模板。请核对原文件、单表结构和支持的公式。')
  }
  const { sourceDigest, columns, rows: rowCount, graphDigest } = inspected
  const conflicts = inspected.conflicts.length
  inspected = undefined
  const bundle = join(root, 'bundle')
  const tools = join(bundle, 'tools')
  const request = z.strictObject({
    approved: z.literal(true),
    sourceDigest: z.literal(sourceDigest),
    name: identifier,
    examples: rows,
  })
  const checkDigest = async () => {
    const current = await loadSheetSources([workbook]).catch(() => null)
    if (!current?.has(sourceDigest)) throw new Error('SHEET_CHANGED')
  }
  let busy = false,
    published
  async function learn({ name, examples }) {
    const lesson = await mkdtemp(join(root, '.lesson-'))
    try {
      const file = join(lesson, 'examples.json')
      const candidate = join(lesson, 'tools')
      await writeFile(file, JSON.stringify(examples), { flag: 'wx', mode: 0o600 })
      const report = await run(
        'learn-sheet',
        workbook,
        '--pin',
        sourceDigest,
        '--name',
        name,
        '--examples',
        file,
        '--confirm-sheet',
        '--tools',
        candidate,
      )
      const { inputs, outputs, training, heldOut } = report
      verify(
        report.authorization === 'none' &&
          report.name === name &&
          report.sourceDigest === sourceDigest &&
          training === examples.length - 1 &&
          heldOut === 1,
      )
      const manifests = await loadTools(candidate)
      const tool = manifests[0]
      const c = tool.contract
      verify(
        manifests.length === 1 &&
          tool.name === name &&
          c.provider === 'sheet' &&
          c.operation === name &&
          c.graphDigest === graphDigest &&
          c.sourceDigest === sourceDigest &&
          c.training === training &&
          c.heldOut === heldOut,
      )
      for (const [side, fields, letters, kind] of [
        ['input', inputs, c.inputColumns, 'input'],
        ['output', outputs, c.outputColumns, 'formula'],
      ]) {
        const actual = c[side + 's'].map((f, i) => ({ name: f.name, column: letters[i] }))
        verify(
          same(actual, fields) &&
            same(fields.map((v) => v.name).sort(), Object.keys(examples[0][side]).sort()) &&
            fields.every((v) =>
              columns.some((col) => col.column === v.column && col.kind === kind),
            ),
        )
      }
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
        '--allow-sheet',
        workbook,
        '--allow-sheet-tool',
        name,
      )
      const expected = transportOptions(tools, {
        allowOrigin: [],
        allowWrite: [],
        only: [name],
        pin,
        allowSheet: [workbook],
        allowSheetTool: [name],
      })
      verify(same(cfg, JSON.parse(JSON.stringify({ mcpServers: { any2mcp: expected } }))))
      await checkDigest()
      await save('bundle/mcp.json', cfg)
      const proof = {
        name,
        training,
        heldOut,
        pin,
        sourceDigest,
        inputs,
        outputs,
        candidates: c.candidates,
        version: c.version,
      }
      published = { proof, config: cfg.mcpServers.any2mcp }
      return proof
    } finally {
      await rm(lesson, { recursive: true, force: true })
    }
  }
  async function train(raw) {
    const req = request.safeParse(raw)
    if (!req.success || busy || published) return { error: '请核对名称、整数字符串和读取授权。' }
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
    if (!published || busy) return { error: '请先完成教学。' }
    const { config, proof } = published
    const record = (fields, type) =>
      z.strictObject(Object.fromEntries(fields.map((f) => [f.name, type])))
    const req = record(proof.inputs, operand).safeParse(raw)
    if (!req.success) return { error: '请输入范围内的规范整数，去掉多余的零和空格。' }
    busy = true
    try {
      await checkDigest()
      const answer = await using(config, async ({ client, call }) => {
        const list = await client.listTools()
        verify(
          !list.nextCursor &&
            list.tools.length === 1 &&
            list.tools[0].name === proof.name &&
            list.tools[0].annotations?.readOnlyHint,
        )
        return record(proof.outputs, result).parse(await call(proof.name, req.data))
      })
      await checkDigest()
      return { answer }
    } catch (e) {
      return failure(e)
    } finally {
      busy = false
    }
  }
  return {
    root,
    info: {
      file: basename(workbook),
      demo,
      synthetic,
      sourceDigest,
      columns,
      rowCount,
      conflicts,
      initial,
      cases: demo ? cases : null,
    },
    train,
    ask,
    get published() {
      return published
    },
  }
}
