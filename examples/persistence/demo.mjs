import assert from 'node:assert/strict'
import { replay } from './replay.mjs'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Command } from 'commander'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { commands } from '../walkthrough/support.mjs'
import { ask } from '../live/ask.mjs'
import { todoFiles, pinned } from '../live/todo.mjs'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const opts = new Command()
  .requiredOption('--out <folder>', 'new service and evidence directory')
  .requiredOption('--endpoint <origin>', 'local model endpoint')
  .option('--model <name>', 'model alias', 'local-operator')
  .option('--mode <scenario>', 'note or all', 'note')
  .option('--quick <folder>', 'QuickNotes files', join(repo, '.any2mcp/persistence/pages'))
  .option('--tasks <folder>', 'TodoMVC files', join(repo, '.any2mcp/todomvc'))
  .option('--pages <folder>', 'MDN examples', join(repo, '.any2mcp/explore/pages'))
  .option('--installed')
  .option('--visible')
  .parse()
  .opts()
if (!['all', 'note'].includes(opts.mode)) throw Error('Unknown scenario')
const all = opts.mode === 'all'
const cli = opts.installed ? resolve('node_modules/any2mcp/dist/cli.js') : join(repo, 'dist/cli.js')
const root = resolve(opts.out)
const { run, read, save } = commands(root, opts.installed)
function verifySource(path, dir) {
  execFileSync(process.execPath, [
    join(repo, 'examples', path, 'fetch.mjs'),
    '--out',
    dir,
    '--verify',
  ])
}
verifySource('persistence', opts.quick)
if (all) {
  verifySource('explore', opts.pages)
  await todoFiles(opts.tasks)
}
await mkdir(dirname(root), { recursive: true, mode: 0o700 })
await mkdir(root, { mode: 0o700 })
const grants = ['--confirm-open', '--confirm-edit', '--confirm-store']
const apps = new Map()
async function generate(key) {
  if (apps.has(key)) return apps.get(key)
  const [path, files] = {
    quick: [resolve(opts.quick, 'index.html'), []],
    tasks: [
      resolve(opts.tasks, 'index.html'),
      Object.keys(pinned).filter((f) => f !== 'index.html'),
    ],
    mdn: [resolve(opts.pages, 'mdn/index.html'), ['index.js', 'style.css']],
  }[key]
  const folder = key + '-service'
  const report = await run(
    key === 'tasks' ? 'live-web' : 'live-explore',
    path,
    ...files.flatMap((f) => ['--asset', f]),
    ...grants,
    ...(opts.visible ? ['--visible'] : []),
    '--out',
    folder,
  )
  assert.equal(report.store, true)
  console.log('生成服务', key, report.actions.join(' · '))
  const app = { key, folder, pin: report.pin, actions: report.actions }
  apps.set(key, app)
  return app
}

// A second process has no editing tools. It checks application data through
// visible controls alone, never by opening the service's data file.
async function reopen({ folder, pin, actions }) {
  const client = new Client({ name: 'independent-reopen', version: '1.0.0' })
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          cli,
          'live-serve',
          join(root, folder),
          '--pin',
          pin,
          '--confirm-open',
          '--confirm-store',
          '--read-only',
        ],
      }),
    )
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      actions.includes('web_open_document') ? ['web_read', 'web_open_document'] : ['web_read'],
    )
    const r = await client.callTool({ name: 'web_read', arguments: {} })
    assert.ok(!r.isError && r.structuredContent)
    const view = r.structuredContent
    assert.ok(!view.controls?.some((c) => c.tool))
    return view
  } finally {
    await client.close()
  }
}
const goals = {
  start: ['quick', '新建一条笔记，标题填写春日远足，正文只写周六九点在北门集合。'],
  amend: [
    'quick',
    '继续编辑上次打开的那条笔记。把集合时间从九点改成十点，保留标题和其余文字。不要新建笔记。',
  ],
  transfer: [
    'quick',
    '读取第一个窗口已打开的笔记，把标题和正文逐字复制到第二个窗口的新笔记中，在第二个窗口提交保存。不要修改第一个窗口。',
    'mdn',
  ],
  read: ['mdn', '告诉我上次保存的笔记标题和正文，不要进行任何改动。'],
  todo: ['tasks', '新建两个待办，分别是打印地图和准备雨衣。'],
  todo2: ['tasks', '查看上次的待办，把打印地图标成已完成，保留其他任务，告诉我还有什么没完成。'],
  handoff: [
    'tasks',
    '看第一个窗口待办列表里还有什么没完成，在第二个窗口新建一条笔记，标题填写出门提醒，正文只填未完成的任务名称。提交保存。',
    'mdn',
  ],
  remove: ['mdn', '请删除标题为春日远足的笔记，保留出门提醒。'],
}
const revision = (state) => state.appData.revision
const note = (state, body) => {
  const fields = state.controls.filter((c) => c.kind === 'text').map((c) => c.value)
  assert.deepEqual(fields, ['春日远足', body])
  assert.equal(state.text.split('春日远足').length, 2)
}
const original = '周六九点在北门集合',
  updated = '周六十点在北门集合'
const spring = ['春日远足', updated],
  reminder = ['出门提醒', '准备雨衣']
const rows = (state, expected) => {
  assert.deepEqual(
    state.controls.filter((c) => c.row).map((c) => c.row),
    expected.map(([name]) => name),
  )
  const lines = state.text.split(/\n+/).map((l) => l.trim())
  for (const [name, body] of expected) {
    const i = lines.indexOf(name)
    assert.ok(i >= 0)
    assert.equal(lines[i + 1], body)
  }
}
function tasks(state, completed) {
  assert.equal(state.view, 'all')
  assert.deepEqual(state.items, [
    { text: '打印地图', completed },
    { text: '准备雨衣', completed: false },
  ])
}
function verify(mode, session, first, other) {
  const initial = session.initial[other ? 'first_web_read' : 'web_read']
  const writes = session.steps.filter((s) => s.output.appData?.changed)
  assert.ok(session.steps.every((s) => s.output.applied !== false))
  assert.equal(revision(first), revision(session.final))
  if (other) {
    assert.equal(revision(other), revision(session.other))
    assert.equal(revision(initial), revision(first))
    assert.ok(
      session.steps.every((s) => !s.tool.startsWith('first_') || s.tool === 'first_web_read'),
    )
  }
  switch (mode) {
    case 'start':
      assert.equal(revision(initial), 0)
      assert.equal(revision(first), 3)
      assert.equal(writes.length, 3)
      note(first, original)
      break
    case 'amend':
      note(initial, original)
      assert.equal(revision(first), 4)
      assert.equal(writes.length, 1)
      assert.equal(writes[0].input.value, updated)
      note(first, updated)
      break
    case 'transfer':
      note(first, updated)
      rows(other, [spring])
      assert.equal(revision(other), 1)
      assert.equal(writes.length, 1)
      break
    case 'read':
      rows(first, [spring])
      assert.equal(revision(first), 1)
      assert.ok(session.steps.every((s) => s.tool === 'web_read'))
      assert.ok(spring.every((s) => session.answer.includes(s)))
      break
    case 'todo':
      assert.equal(initial.count, 0)
      tasks(first, false)
      assert.equal(revision(first), 2)
      assert.equal(writes.length, 2)
      break
    case 'todo2':
      tasks(initial, false)
      tasks(first, true)
      assert.equal(revision(first), 3)
      assert.equal(writes.length, 1)
      assert.ok(session.answer.includes('准备雨衣'))
      break
    case 'handoff':
      tasks(first, true)
      rows(session.initial.second_web_read, [spring])
      rows(other, [spring, reminder])
      assert.equal(revision(other), 2)
      assert.equal(writes.length, 1)
      assert.equal(first.items.find((i) => !i.completed).text, reminder[1])
      break
    case 'remove':
      rows(initial, [spring, reminder])
      rows(first, [reminder])
      assert.ok(!first.text.includes(spring[0]))
      assert.equal(revision(first), 3)
      assert.equal(writes.length, 1)
      assert.equal(writes[0].input.row, spring[0])
      break
  }
}
const checks = []
for (const [mode, [key, goal, otherKey]] of Object.entries(goals)) {
  if (!all && !['start', 'amend'].includes(mode)) continue
  const first = await generate(key),
    other = otherKey ? await generate(otherKey) : null
  console.log('任务', mode, goal)
  await ask(
    cli,
    [
      first.folder,
      '--pin',
      first.pin,
      ...grants,
      ...(other ? ['--with', other.folder, '--with-pin', other.pin, '--confirm-share'] : []),
      '--endpoint',
      opts.endpoint,
      '--model',
      opts.model,
      '--goal',
      goal,
      '--max-steps',
      '14',
      '--out',
      mode,
    ],
    root,
  )
  const session = await read(mode + '/session.json')
  for (const file of other ? ['page.png', 'other-page.png'] : ['page.png'])
    assert.ok((await readFile(join(root, mode, file))).length > 100)
  console.log('模型回答', session.answer)
  const reopened = await reopen(first),
    second = other ? await reopen(other) : undefined
  await save(mode + '/reopened.json', {
    [key]: reopened,
    ...(other ? { [other.key]: second } : {}),
  })
  verify(mode, session, reopened, second)
  const revisions = {
    [key]: revision(reopened),
    ...(other ? { [other.key]: revision(second) } : {}),
  }
  console.log('关闭连接后只读复验通过', mode, revisions)
  checks.push({
    mode,
    revisions,
    actions: session.steps.map(({ tool, input }) => ({ tool, input })),
    stateVerified: true,
  })
}
await save('checks.json', { model: opts.model, checks })
await replay(root)
console.log('本机回放', join(root, 'replay.html'))
