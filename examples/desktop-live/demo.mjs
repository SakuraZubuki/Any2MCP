import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { ask } from '../live/ask.mjs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Command } from 'commander'
import { commands } from '../walkthrough/support.mjs'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const opts = new Command()
  .requiredOption('--out <folder>', 'new directory')
  .requiredOption('--endpoint <origin>', 'local model server')
  .option('--model <id>', 'local model alias', 'local-operator')
  .option(
    '--apps <folder>',
    'reviewed macOS test bundles built with fetch.mjs',
    join(repo, '.any2mcp/desktop/apps'),
  )
  .option(
    '--fixtures <folder>',
    'local apps from build.mjs',
    join(repo, '.any2mcp/desktop/fixtures'),
  )
  .option('--pages <folder>', 'reviewed local web pages', join(repo, '.any2mcp/explore/pages'))
  .option('--mode <name>', 'cross, scientific, price, title, trip, all', 'cross')
  .option('--goal <task>', 'custom request without example assertions')
  .option('--visible', 'show the web application as well')
  .option('--installed')
  .parse()
  .opts()
const goals = {
  cross:
    '请使用桌面计算器的按钮计算 12 × 7，按等号后读出屏幕结果。然后在网页笔记里新建一条笔记，标题写 Product，正文只填桌面显示的数字。提交保存。',
  scientific: '请用桌面计算器的按钮计算 12 × 7，按等号后读出屏幕上的结果。',
  price: '请先使用 1 200 ₽ 的价格预设，再把月销量的滑块设为 175。告诉我软件显示的 result-month。',
  title: '输入标题 hello   mac，勾选英文大写和加书名号，再点击生成标题，告诉我排版结果。',
  trip: '请把每晚金额设为 125，晚数为 2，勾选含税，然后计算。告诉我窗口显示的总价。',
}
if (!Object.hasOwn(goals, opts.mode) && !(opts.mode === 'all' && !opts.goal))
  throw Error('Choose one mode for a custom request.')
const modes = opts.mode === 'all' ? Object.keys(goals) : [opts.mode]
const names = {
  cross: 'Scientific',
  scientific: 'Scientific',
  price: 'PriceProfit',
  title: 'TitleLab',
  trip: 'TripLedger',
}
if (modes.some((m) => ['scientific', 'price', 'cross'].includes(m)))
  execFileSync(process.execPath, [
    join(repo, 'examples/desktop-live/fetch.mjs'),
    '--out',
    opts.apps,
    '--verify',
  ])
if (modes.includes('cross'))
  execFileSync(process.execPath, [
    join(repo, 'examples/explore/fetch.mjs'),
    '--out',
    opts.pages,
    '--verify',
  ])
const root = resolve(opts.out)
await mkdir(dirname(root), { recursive: true, mode: 0o700 })
await mkdir(root, { mode: 0o700 })
const cli = opts.installed ? resolve('node_modules/any2mcp/dist/cli.js') : join(repo, 'dist/cli.js')
const { run, read, save } = commands(root, opts.installed)
const access = ['--confirm-open', '--confirm-edit']
const generated = new Map()
async function desktop(mode) {
  const name = names[mode]
  if (generated.has(name)) return generated.get(name)
  const dir = mode === 'trip' || mode === 'title' ? opts.fixtures : opts.apps
  const file = resolve(dir, name + '.app')
  console.log('查看应用窗口', file)
  const preview = await run('live-desktop', file, '--confirm-open', '--out', name + '-preview')
  assert.deepEqual(preview.actions, ['desktop_read'])
  const { approval, candidates } = preview.identity
  console.log('窗口控件', candidates.map((c) => c.control.label).join(' · '))
  // This demonstration grants the entire initial keypad or the two local
  // test panels. PriceProfit receives only the two named controls.
  const grants =
    mode === 'price'
      ? ['--allow-control', 'Цена 1 200 ₽', '--allow-control', 'Изменить: Продажи за месяц']
      : ['--approve-visible', approval]
  if (name !== 'Scientific') grants.push('--confirm-trials')
  const folder = name + '-service'
  const report = await run('live-desktop', file, '--out', folder, ...access, ...grants)
  console.log('MCP 已生成', report.actions.length, '个工具')
  const service = { folder, pin: report.pin }
  generated.set(name, service)
  return service
}
async function notes() {
  const folder = 'notes-service'
  const report = await run(
    'live-explore',
    resolve(opts.pages, 'mdn/index.html'),
    '--asset',
    'style.css',
    '--asset',
    'index.js',
    ...access,
    '--out',
    folder,
    ...(opts.visible ? ['--visible'] : []),
  )
  return ['--with', folder, '--with-pin', report.pin, '--confirm-share']
}
function verify(mode, { final, other, steps }) {
  const value = (label) => final.controls.find((c) => c.label === label)?.value
  if (mode === 'scientific' || mode === 'cross') {
    const result = final.text.split('\n')[0]
    assert.equal(result, '84')
    const screens = steps
      .filter((s) => s.tool.startsWith('desktop_press_'))
      .map((s) => s.output.text.split('\n')[0])
    assert.ok(screens.includes('12') && screens.includes('7') && screens.at(-1) === result)
    if (mode === 'cross') {
      const lines = other.text.split(/\n+/).map((x) => x.trim())
      const title = lines.indexOf('Product')
      assert.ok(title >= 0 && lines[title + 1] === result)
      assert.ok(!lines.includes('No notes stored.'))
      assert.ok(other.controls.filter((c) => c.kind === 'text').every((c) => c.value === ''))
      const readIndex = steps.findIndex((s) => s.output.text.split('\n')[0] === result)
      assert.ok(
        steps.findIndex((s) => s.tool.startsWith('web_set_') && s.input.value === result) >
          readIndex,
      )
    }
  } else if (mode === 'price') {
    assert.equal(value('Изменить: Продажи за месяц'), '175')
    assert.match(final.text, /result-month = 36\s700 ₽/)
    assert.ok(steps.some((s) => /result-month = 12\s400 ₽/.test(s.output.text)))
  } else if (mode === 'trip') {
    assert.match(final.text, /Total = USD 280\.00/)
    assert.equal(value('Include tax'), true)
    assert.equal(Number(value('Amount')), 125)
    assert.equal(Number(value('Nights')), 2)
  } else {
    assert.match(final.text, /《HELLO MAC》/)
    assert.ok(value('英文大写') && value('加书名号'))
  }
}
const checks = []
for (const mode of modes) {
  const service = await desktop(mode)
  const second = mode === 'cross' ? await notes() : []
  const goal = opts.goal ?? goals[mode]
  console.log('目标', goal)
  await ask(
    cli,
    [
      service.folder,
      '--pin',
      service.pin,
      ...access,
      ...second,
      '--model',
      opts.model,
      '--endpoint',
      opts.endpoint,
      '--out',
      mode,
      '--goal',
      goal,
    ],
    root,
  )
  const result = await read(mode + '/session.json')
  assert.deepEqual(result.final, await read(mode + '/desktop.json'))
  if (mode === 'cross') assert.ok((await readFile(join(root, mode, 'page.png'))).length > 100)
  console.log('模型回答', result.answer)
  if (!opts.goal) verify(mode, result)
  checks.push({ mode, tools: result.steps.map((s) => s.tool), stateVerified: !opts.goal })
  console.log(opts.goal ? '已保存窗口回读，请核对自选任务' : '应用回读通过', join(root, mode))
}
await save('checks.json', { model: opts.model, checks })
