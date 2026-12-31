import { Command } from 'commander'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { launch } from '../../dist/browser.js'
import { session } from './session.mjs'

function explain(e) {
  const code = e?.message ?? ''
  if (code === 'AGREEMENT_MISMATCH') return '来源的答案不一致，本次不显示结果。'
  if (code.startsWith('LESSON_') || code === 'GENERATE_INVALID_PROJECT')
    return '请检查名称和示范格式。名称需要以英文字母开头，只能用字母、数字和下划线。'
  if (code.includes('HOLDOUT')) return '验收未通过。请检查保留的输入和正确答案。'
  if (code.includes('AMBIGUOUS')) return '有多个解释符合示范，请增加能区分它们的训练行。'
  if (code.includes('NO_MATCH')) return '没有找到符合示范的操作。请核对输入、中间值和答案。'
  if (code === 'DISCOVER_VARIATION') return '输入需要彼此不同，至少两条训练记录的结果需要不同。'
  if (code === 'DISCOVER_NAMES' || code === 'DISCOVER_REQUEST' || code === 'DISCOVER_FIELDS')
    return '请检查示范格式和字段名。用英文字母开头，后面可用字母、数字或下划线。'
  if (code === 'DISCOVER_ROUTE_CHANGED') return '来源已变动。请核实文件、列和操作后再试。'
  if (code === 'DISCOVER_CALL_LIMIT' || code === 'DISCOVER_SEARCH_LIMIT')
    return '候选过多，请缩小授权范围再学习。'
  if (code.startsWith('LABELS_')) return '未找到可核验的结果，请检查输入和来源。'
  return '未完成。请检查来源、应用和授权，或在新目录中重试。'
}

export async function withDesk(app, action, asset = new URL('./index.html', import.meta.url)) {
  const headless = !!action
  const browser = await launch(headless)
  let pending,
    valid = true
  try {
    const context = await browser.newContext({
      offline: true,
      acceptDownloads: false,
      serviceWorkers: 'block',
      permissions: [],
      viewport: headless ? { width: 1280, height: 850 } : null,
    })
    await context.route('**/*', (r) => r.abort())
    await context.routeWebSocket('**/*', (s) => s.close())
    const page = await context.newPage()
    const close = () => {
      valid = false
      void context.close().catch(() => {})
    }
    for (const event of ['framenavigated', 'frameattached', 'popup']) page.on(event, close)
    for (const op of ['train', 'ask'])
      await page.exposeBinding(op, async (source, input) => {
        if (
          !valid ||
          pending ||
          source.page !== page ||
          source.frame !== page.mainFrame() ||
          page.url() !== 'about:blank'
        )
          return { error: '当前无法操作。' }
        pending = app[op](input)
        try {
          return await pending
        } catch (e) {
          return { error: explain(e) }
        } finally {
          pending = undefined
        }
      })
    await page.setContent(await readFile(asset, 'utf8'))
    await page.evaluate((info) => window.init(info), app.info)
    if (action) return await action(page)
    await page.waitForEvent('close', { timeout: 0 })
  } finally {
    valid = false
    await pending?.catch(() => {})
    await browser.close()
  }
}

async function main() {
  const opts = new Command()
    .requiredOption('--out <folder>', 'New private output directory')
    .option('--file <snapshot>', 'Allow reading this one dataset')
    .option('--page <url>', 'Allow reading this loopback table')
    .option('--spec <document>', 'Local OpenAPI JSON')
    .option('--origin <url>', 'Approved loopback API origin')
    .option(
      '--candidate <operation>',
      'Allow testing this read operation (repeatable)',
      (v, a) => [...a, v],
      [],
    )
    .option('--with-editor', 'Allow temporary VS Code buffers')
    .option('--with-vim', 'Allow temporary Vim buffers')
    .option('--keep-examples', 'Save the observations in lesson.json')
    .option('--installed', 'Use the local install in this directory')
    .option('--check', 'Run headless checks with synthetic data only')
    .parse()
    .opts()
  const app = await session(opts)
  console.log('输出目录', app.root)
  const checks = opts.check ? await import('./check.mjs') : undefined
  try {
    await withDesk(app, checks ? checks.during(app) : undefined)
  } finally {
    app.close()
  }
  if (checks) await checks.after(app)
  if (app.published) console.log('已保存 task.json', app.published.name)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
