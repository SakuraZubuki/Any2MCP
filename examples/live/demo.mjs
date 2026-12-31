import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Command } from 'commander'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { commands } from '../walkthrough/support.mjs'
import { todoFiles, pinned } from './todo.mjs'

const opts = new Command()
  .requiredOption('--out <new-folder>')
  .requiredOption('--endpoint <local-origin>')
  .option('--model <id>', 'local model alias', 'local-operator')
  .option('--installed')
  .option('--visible', 'show the controlled web session')
  .option('--mode <name>', 'transfer, edit, web or all', 'transfer')
  .option('--file <path>', 'use this private scratch document instead of the example')
  .option(
    '--goal <request>',
    'use a different request, disabling the matching demonstration assertions',
  )
  .parse()
  .opts()
if (
  !['transfer', 'edit', 'web', 'all'].includes(opts.mode) ||
  (opts.mode === 'all' && (opts.goal || opts.file)) ||
  (opts.file && (!opts.goal || opts.mode === 'web'))
)
  throw new Error('Use --file together with a --goal in transfer or edit mode.')
const repo = fileURLToPath(new URL('../../', import.meta.url))
const cli = opts.installed ? resolve('node_modules/any2mcp/dist/cli.js') : join(repo, 'dist/cli.js')
const site = join(repo, '.any2mcp/todomvc')
const root = resolve(opts.out)
const { run, read, save } = commands(root, opts.installed)
const modes = opts.mode === 'all' ? ['transfer', 'edit', 'web'] : [opts.mode]
if (opts.mode !== 'edit') await todoFiles(site)
await mkdir(dirname(root), { recursive: true, mode: 0o700 })
await mkdir(root, { mode: 0o700 })
const items = ['校对第七章', '整理展厅照片', '确认周五场地']
const packing = 'PACKING LIST\nkiwi\napple\nkiwi\nbanana\nEND'
const permissions = ['--confirm-open', '--confirm-edit']
const goals = {
  transfer:
    '请读取 VS Code 里的清单，每行对应一个任务。在网页待办列表中按原顺序添加这些任务，任务名与原文完全相同。只完成第二个任务。最后查看全部任务并告诉我还有几项未完成。',
  edit: '请先读取文档，保留首行标题和末行 END 不动。选中中间的第2到5行，去掉重复行，然后按字母升序排序。最后告诉我实际得到的文本。',
  web: '在待办列表中新建「检查文档」和「整理截图」，只勾选完成「检查文档」，最后查看全部任务。',
}
async function editor(mode) {
  const name = mode === 'edit' ? 'editor' : 'list'
  const file = opts.file ? resolve(opts.file) : join(root, name + '.txt')
  if (!opts.file)
    await writeFile(file, mode === 'edit' ? packing : items.join('\n'), { mode: 0o600, flag: 'wx' })
  console.log('正在打开 VS Code，验证本机可用操作。')
  const server = await run(
    'live-code',
    file,
    '--out',
    name,
    ...(mode === 'edit' ? permissions : ['--confirm-open']),
  )
  if (mode === 'transfer') assert.deepEqual(server.actions, ['code_read'])
  console.log('VS Code MCP', server.actions.join(' · '))
  return { name, server }
}
let board
async function webpage() {
  if (board) return board
  console.log('正在使用隔离副本学习 TodoMVC 的新增、勾选、撤回和筛选操作。')
  const assets = Object.keys(pinned)
    .filter((f) => f !== 'index.html')
    .flatMap((name) => ['--asset', name])
  const server = await run(
    'live-web',
    join(site, 'index.html'),
    ...assets,
    '--out',
    'board',
    ...permissions,
    ...(opts.visible ? ['--visible'] : []),
  )
  console.log('TodoMVC MCP', server.actions.join(' · '))
  board = { name: 'board', server }
  return board
}
async function ask(args) {
  // Stream actual model decisions. None of these events drive the program.
  const child = spawn(process.execPath, [cli, 'live-agent', ...args, '--trace'], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  const done = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error('LIVE_AGENT_EXIT'))))
  })
  const events = createInterface({ input: child.stderr })
  events.on('line', (line) => {
    try {
      const event = JSON.parse(line)
      if (event.type === 'call') console.log('AI →', event.tool, JSON.stringify(event.input))
      if (event.type === 'result')
        console.log('应用 →', JSON.stringify(event.output.items ?? event.output.text))
    } catch {
      console.error(line)
    }
  })
  await done
}
const checks = []
for (const mode of modes) {
  const code = mode === 'web' ? undefined : await editor(mode)
  const primary = mode === 'edit' ? code : await webpage()
  const goal = opts.goal ?? goals[mode]
  console.log('\n目标', goal)
  const extra =
    mode === 'transfer'
      ? ['--with', code.name, '--with-pin', code.server.pin, '--confirm-share']
      : []
  await ask([
    primary.name,
    '--pin',
    primary.server.pin,
    ...permissions,
    ...extra,
    '--endpoint',
    opts.endpoint,
    '--model',
    opts.model,
    '--goal',
    goal,
    '--out',
    mode,
  ])
  const report = await read(mode + '/session.json')
  const { final, answer, steps } = report
  console.log('AI 回答', answer)
  if (!opts.goal) {
    if (mode === 'edit') {
      assert.equal(final.text, 'PACKING LIST\napple\nbanana\nkiwi\nEND')
      assert.equal(await readFile(join(root, 'editor.txt'), 'utf8'), packing)
      assert.equal(await readFile(join(root, mode, 'result.txt'), 'utf8'), final.text)
    } else {
      const titles = mode === 'transfer' ? items : ['检查文档', '整理截图']
      assert.equal(final.view, 'all')
      assert.deepEqual(
        final.items,
        titles.map((text, i) => ({ text, completed: i === (mode === 'transfer' ? 1 : 0) })),
      )
      assert.equal(final.activeCount, titles.length - 1)
      if (mode === 'transfer') {
        assert.deepEqual(report.other.lines, items)
        assert.ok(items.every((s) => !goal.includes(s)))
        const first = steps.findIndex((s) => s.tool === 'code_read')
        assert.ok(first >= 0 && first < steps.findIndex((s) => s.tool === 'web_add'))
      }
    }
  }
  checks.push({ mode, tools: steps.map((s) => s.tool), stateVerified: !opts.goal })
  console.log(opts.goal ? '请核对应用回读' : '应用回读通过', join(root, mode))
}
await save('checks.json', { model: opts.model, checks })
