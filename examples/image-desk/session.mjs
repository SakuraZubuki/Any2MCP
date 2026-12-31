import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { fixtures } from '../raster/fixtures.mjs'
import { commands, using } from '../walkthrough/support.mjs'

const supported = ['magick', 'exiftool', 'sips']
const name = 'measure'
const amount = z.string().regex(/^[1-9]\d{0,14}$/)
const answer = z.strictObject({ amount })
const digest = z.string().regex(/^[a-f0-9]{64}$/)
function verify(ok) {
  if (!ok) throw new Error('IMAGE_DESK_UNEXPECTED')
}
function explain(error) {
  const message = String(error.stderr ?? error.message)
  if (message.includes('RASTER_HOLDOUT')) return '验收未通过。请核对最后一张图是否用了相同的量法。'
  if (message.includes('RASTER_AMBIGUOUS')) return '多种量法符合示范，请补充宽高不同的图片。'
  if (message.includes('RASTER_NO_VARIATION'))
    return '示范答案需要有变化。请为前几行选择不同尺寸的图片。'
  if (message.includes('RASTER_NO_MATCH')) return '没有量法能解释这些答案。请核对原图尺寸及示范。'
  if (/RASTER_IMAGE|RASTER_COLLECTION|RASTER_CHANGED|IMAGE_DESK_CHANGED/.test(message))
    return '图片集合无法核对。请检查原图和清单，用新目录重新开始。'
  if (/RASTER_FAILED|RASTER_READER|RASTER_DISAGREEMENT/.test(message))
    return '读取工具不可用或读数不一致。请核实本机安装和授权。'
  return '验证未完成。请检查已安装的工具和图片清单，或在新目录中重试。'
}

export async function session(options) {
  if (options.check && options.collection !== undefined)
    throw new Error('IMAGE_DESK_CHECK 仅使用合成图片，请移除 --collection。')
  const readers = options.reader?.length ? options.reader : supported
  if (readers.some((r) => !supported.includes(r)) || new Set(readers).size !== readers.length)
    throw new Error('IMAGE_DESK_READER 请选择 magick、exiftool、sips，每项最多一次。')
  const runtime = options.installed
    ? resolve('node_modules/any2mcp/dist')
    : fileURLToPath(new URL('../../dist', import.meta.url))
  const backend = (path) => import(pathToFileURL(join(runtime, path)).href)
  const { snapshot } = await backend('raster/collection.js')
  const { loadTools } = await backend('capability.js')
  const { catalogPin } = await backend('team/contract.js')
  const { transportOptions } = await backend('client.js')

  const out = resolve(options.out)
  await mkdir(dirname(out), { recursive: true, mode: 0o700 })
  await mkdir(out, { mode: 0o700 })
  const root = await realpath(out)
  const { run, save } = commands(root, options.installed)
  const synthetic = options.collection === undefined
  const records = synthetic ? await fixtures(root) : null
  const collection = synthetic ? join(root, 'images.json') : resolve(options.collection)
  const initial = await snapshot(collection)
  const { items, sourceDigest } = initial
  digest.parse(sourceDigest)
  if (items.size < 3) throw new Error('IMAGE_DESK_SIZE 请在清单中提供至少三张图片。')
  const images = Array.from(items, ([id, item]) => ({
    id,
    width: item.width,
    height: item.height,
    url: 'data:image/png;base64,' + item.bytes.toString('base64'),
  }))
  const key = z.strictObject({ image: z.string().refine((id) => items.has(id)) })
  const request = z.strictObject({
    approved: z.literal(true),
    examples: z
      .array(z.strictObject({ input: key, output: answer }))
      .min(3)
      .max(12)
      .refine((rows) => new Set(rows.map((e) => e.input.image)).size === rows.length),
  })
  const bundle = join(root, 'bundle')
  const tools = join(bundle, 'tools')
  let published,
    busy = false
  async function unchanged() {
    try {
      if ((await snapshot(collection)).sourceDigest === sourceDigest) return
    } catch {}
    throw new Error('IMAGE_DESK_CHANGED')
  }
  const value = (field, id) => {
    const item = items.get(id)
    return String(field === 'pixels' ? item.width * item.height : item[field])
  }

  async function learn(examples) {
    await unchanged()
    const lesson = await mkdtemp(join(root, '.lesson-'))
    try {
      const file = join(lesson, 'examples.json')
      const candidate = join(lesson, 'tools')
      await writeFile(file, JSON.stringify(examples), { mode: 0o600, flag: 'wx' })
      const result = await run(
        'learn-image',
        collection,
        ...readers.flatMap((v) => ['--reader', v]),
        '--name',
        name,
        '--examples',
        file,
        '--tools',
        candidate,
        '--confirm-images',
        '--expect-images',
        sourceDigest,
      )
      await unchanged()
      const field = result.fields?.[0]?.field
      verify(
        result.name === name &&
          result.authorization === 'none' &&
          result.sourceDigest === sourceDigest &&
          same(result.readers, readers) &&
          ['height', 'width', 'pixels'].includes(field) &&
          same(result.fields, [{ alias: 'amount', field }]) &&
          result.training === examples.length - 1 &&
          result.heldOut === 1 &&
          examples.every((e) => value(field, e.input.image) === e.output.amount),
      )
      const manifests = await loadTools(candidate)
      const tool = manifests[0]
      verify(
        manifests.length === 1 &&
          tool.name === name &&
          tool.contract.provider === 'raster' &&
          same(
            tool.contract.engines.map((e) => e.reader),
            readers,
          ) &&
          tool.evidence.fingerprint === result.fingerprint &&
          tool.contract.sourceDigest === sourceDigest &&
          same(tool.contract.fields, result.fields),
      )
      const pin = catalogPin(manifests)
      await mkdir(bundle, { mode: 0o700 })
      await rename(candidate, tools)
      const cfg = await run(
        'config',
        '--tools',
        tools,
        '--only',
        name,
        '--pin',
        pin,
        '--allow-images',
        collection,
        ...readers.flatMap((v) => ['--allow-reader', v]),
      )
      const expected = transportOptions(tools, {
        only: [name],
        pin,
        allowOrigin: [],
        allowWrite: [],
        allowImages: [collection],
        allowReader: readers,
      })
      verify(same(cfg, JSON.parse(JSON.stringify({ mcpServers: { any2mcp: expected } }))))
      await unchanged()
      await save('bundle/mcp.json', cfg)
      published = { name, pin, field, report: result, config: cfg.mcpServers.any2mcp }
      return { field, pin, training: result.training }
    } finally {
      await rm(lesson, { recursive: true, force: true })
    }
  }
  async function train(raw) {
    const req = request.safeParse(raw)
    if (!req.success || busy || published)
      return { error: '请确认读取范围，并为不同图片分别填写正整数。' }
    busy = true
    try {
      return await learn(req.data.examples)
    } catch (e) {
      return { error: explain(e) }
    } finally {
      busy = false
    }
  }
  async function ask(raw) {
    const req = key.safeParse(raw)
    if (!req.success || !published || busy)
      return { error: '请先完成示范，并从已批准的清单选择图片。' }
    busy = true
    try {
      await unchanged()
      const result = await using(published.config, async ({ client, call }) => {
        const list = await client.listTools()
        verify(
          !list.nextCursor &&
            list.tools.length === 1 &&
            list.tools[0].name === name &&
            list.tools[0].annotations?.readOnlyHint,
        )
        return answer.parse(await call(name, req.data))
      })
      await unchanged()
      verify(result.amount === value(published.field, req.data.image))
      return result
    } catch (e) {
      return { error: explain(e) }
    } finally {
      busy = false
    }
  }
  return {
    root,
    records,
    info: { images, sourceDigest, readers, synthetic },
    train,
    ask,
    get published() {
      return published
    },
  }
}
