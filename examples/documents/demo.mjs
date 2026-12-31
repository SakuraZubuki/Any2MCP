import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Command } from 'commander'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { commands } from '../walkthrough/support.mjs'
import { ask } from '../live/ask.mjs'
import { replay } from '../persistence/replay.mjs'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const opts = new Command()
  .requiredOption('--out <folder>', 'new directory for services and recordings')
  .requiredOption('--endpoint <origin>', 'local model endpoint')
  .option('--model <name>', 'model alias', 'local-operator')
  .option('--quick <folder>', 'QuickNotes files', join(repo, '.any2mcp/persistence/pages'))
  .option('--scribble <folder>', 'Scribble files', join(repo, '.any2mcp/documents/scribble'))
  .option('--installed')
  .option('--visible')
  .parse()
  .opts()
const cli = opts.installed ? resolve('node_modules/any2mcp/dist/cli.js') : join(repo, 'dist/cli.js')
const root = resolve(opts.out)
const { run, read, save } = commands(root, opts.installed)
const grants = ['--confirm-open', '--confirm-store']
const opener = 'web_open_document'
const apps = {}
const tasks = {
  hike: ['quick', '新建一条笔记，标题填写森林徒步，正文只写周六九点在北门集合。'],
  photo: ['quick', '新建一条笔记，标题填写摄影展，正文只写周日三点去美术馆。'],
  club: ['quick', '新建一条笔记，标题填写读书会，正文只写周五晚上七点带上书。'],
  reschedule: ['quick', '打开森林徒步这篇笔记，把正文中的九点改成十点，保留原来的标题和其他文字。'],
  inspect: [
    'quick',
    '帮我查一下去看照片作品的活动安排在什么时候、什么地方。查阅相应笔记并按原文回答。',
  ],
  rename: ['quick', '把摄影展这篇笔记的标题改成城市摄影，正文保持不变。'],
  recipe: ['scribble', '编辑当前打开的空白笔记，标题填菜谱，正文只写豆腐和青菜。'],
  copy: [
    'quick',
    '读取第一窗口的森林徒步笔记，把它的标题和正文原样复制到第二窗口的一篇新笔记里。不要修改第一窗口。',
    'scribble',
  ],
  revise: ['scribble', '打开菜谱，把正文里的青菜改成白菜，保留其他文字。'],
}

for (const [key, folder] of [
  ['quick', 'persistence'],
  ['scribble', 'documents'],
]) {
  execFileSync(process.execPath, [
    join(repo, 'examples', folder, 'fetch.mjs'),
    '--out',
    opts[key],
    '--verify',
  ])
}
await mkdir(dirname(root), { recursive: true, mode: 0o700 })
await mkdir(root, { mode: 0o700 })
for (const key of ['quick', 'scribble']) {
  const folder = key + '-service'
  const report = await run(
    'live-explore',
    resolve(opts[key], 'index.html'),
    ...(key === 'quick' ? [] : ['--asset', 'style.css', '--asset', 'script.js']),
    ...grants,
    '--confirm-edit',
    ...(opts.visible ? ['--visible'] : []),
    '--out',
    folder,
  )
  assert.ok(report.store && report.actions.includes(opener))
  assert.equal(report.identity.documents.trials.length, 2)
  console.log('生成服务', key, report.actions.join(' · '))
  apps[key] = { folder, pin: report.pin }
}

// Use a separate read-only MCP process. Traverse every title, including
// records the model should not have touched. Compare the actual editors.
async function reopen(key) {
  const app = apps[key]
  const client = new Client({ name: 'document-reader', version: '1.0.0' })
  async function inspect(name, input = {}) {
    const r = await client.callTool({ name, arguments: input })
    assert.ok(!r.isError && r.structuredContent)
    const view = r.structuredContent
    assert.ok(view.controls.every((c) => !c.tool || c.tool === opener))
    return view
  }
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          cli,
          'live-serve',
          join(root, app.folder),
          '--pin',
          app.pin,
          ...grants,
          '--read-only',
        ],
      }),
    )
    const { tools } = await client.listTools()
    assert.deepEqual(tools.map((t) => t.name).sort(), [opener, 'web_read'])
    assert.ok(tools.every((t) => t.annotations.readOnlyHint))
    const start = await inspect('web_read')
    const { active, titles } = start.documents
    const records = []
    for (const title of [active, ...titles.filter((t) => t !== active)]) {
      const view = title === active ? start : await inspect(opener, { row: title })
      assert.equal(view.documents.active, title)
      assert.equal(view.appData.revision, start.appData.revision)
      const [heading, body] = view.controls.filter((c) => c.kind === 'text').slice(-2)
      assert.equal(heading.value, title)
      records.push({ title, body: body.value })
    }
    return { ...start, records }
  } finally {
    await client.close()
  }
}

const a = ['森林徒步', '周六九点在北门集合'],
  after = ['森林徒步', '周六十点在北门集合']
const b = ['摄影展', '周日三点去美术馆'],
  renamed = ['城市摄影', b[1]]
const c = ['读书会', '周五晚上七点带上书']
const r = ['菜谱', '豆腐和青菜'],
  changed = ['菜谱', '豆腐和白菜']
const expected = {
  hike: { quick: [3, a] },
  photo: { quick: [6, b, a] },
  club: { quick: [9, c, b, a] },
  reschedule: { quick: [10, c, b, after] },
  inspect: { quick: [10, c, b, after] },
  rename: { quick: [11, c, renamed, after] },
  recipe: { scribble: [2, r] },
  copy: { quick: [11, c, renamed, after], scribble: [5, after, r] },
  revise: { scribble: [6, after, changed] },
}

const checks = []
for (const [mode, [key, goal, other]] of Object.entries(tasks)) {
  const app = apps[key]
  console.log('任务', mode, goal)
  await ask(
    cli,
    [
      app.folder,
      '--pin',
      app.pin,
      ...grants,
      mode === 'inspect' ? '--read-only' : '--confirm-edit',
      ...(other
        ? ['--with', apps[other].folder, '--with-pin', apps[other].pin, '--confirm-share']
        : []),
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
  console.log('模型回答', session.answer)
  const reopened = {},
    revisions = {}
  for (const [name, [revision, ...notes]] of Object.entries(expected[mode])) {
    const shot = join(root, mode, name === other ? 'other-page.png' : 'page.png')
    assert.ok((await readFile(shot)).length > 100)
    const view = await reopen(name)
    reopened[name] = view
    revisions[name] = view.appData.revision
    assert.equal(revisions[name], revision)
    assert.deepEqual(
      view.records.map(({ title, body }) => [title, body]),
      notes,
    )
  }
  const target = { reschedule: a, inspect: b, rename: b, copy: after, revise: r }[mode]
  if (target) {
    const prefix = other ? 'first_web_' : 'web_'
    assert.notEqual(session.initial[prefix + 'read'].documents.active, target[0])
    const switched = session.steps.find(
      (s) => s.tool === prefix + 'open_document' && s.input.row === target[0],
    )
    assert.ok(switched?.output.applied)
    assert.equal(switched.output.documents.active, target[0])
    assert.equal(switched.output.controls.filter((c) => c.kind === 'text').at(-1).value, target[1])
  }
  if (mode === 'inspect') {
    assert.ok(!goal.includes(b[0]))
    assert.equal(session.readingTarget, b[0])
    assert.ok(session.answer.includes(b[1]))
    assert.ok(session.steps.every((s) => [opener, 'web_read'].includes(s.tool)))
  }
  if (mode === 'copy') {
    assert.ok(
      session.steps.every(
        (s) =>
          !s.tool.startsWith('first_') ||
          ['first_web_read', 'first_web_open_document'].includes(s.tool),
      ),
    )
  }
  await save(mode + '/reopened.json', reopened)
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
