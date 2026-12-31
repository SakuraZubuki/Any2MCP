import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Command } from 'commander'
import { commands } from '../walkthrough/support.mjs'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const opts = new Command()
  .requiredOption('--out <folder>', 'new evidence directory')
  .requiredOption('--endpoint <origin>', 'local model origin')
  .option('--apps <folder>', 'reviewed pages from fetch.mjs', join(repo, '.any2mcp/explore/pages'))
  .option('--mode <name>', 'handoff, notes, diff, indent, all', 'handoff')
  .option('--model <name>', 'model alias', 'local-operator')
  .option('--installed')
  .option('--visible')
  .option('--goal <request>', 'new goal, disables the fixed example assertions')
  .option('--target <file>', 'use another approved local HTML page with --goal')
  .option(
    '--asset <path>',
    'approved local JS or CSS relative to --target',
    (path, paths) => [...paths, path],
    [],
  )
  .parse()
  .opts()
const goals = {
  handoff:
    '第一个网页计算传输时间，文件大小填 4，传输速度填 128。读取它显示的分钟数。然后在第二个网页新建一条笔记，标题填写 Transfer，正文只填第一个网页显示的数字和英文单位 minutes。',
  notes: '请新建一条笔记，标题是「星空观测」，正文为「周六晚记得带望远镜」。完成后看一下列表。',
  diff: '请在原文中填写 Gate A，修改版中填写 Gate B。然后使用页面比较这两段文字，告诉我区别。',
  indent:
    '请在文本框中输入两行英文，第一行是两个空格加 Aurora，第二行是四个空格加 Night。请使用网页按钮先去除所有行首缩进，再为每一行加上引用标记。告诉我最终文本。',
}
if (opts.target) {
  if (!opts.goal || opts.mode !== 'handoff')
    throw Error('Supply --target together with --goal and omit --mode.')
} else {
  if (
    opts.asset.length ||
    !(Object.hasOwn(goals, opts.mode) || (opts.mode === 'all' && !opts.goal))
  )
    throw Error('Invalid example options.')
  execFileSync(process.execPath, [
    join(repo, 'examples/explore/fetch.mjs'),
    '--out',
    opts.apps,
    '--verify',
  ])
}
const root = resolve(opts.out)
await mkdir(dirname(root), { recursive: true, mode: 0o700 })
await mkdir(root, { mode: 0o700 })
const cli = opts.installed ? resolve('node_modules/any2mcp/dist/cli.js') : join(repo, 'dist/cli.js')
const { run, read, save } = commands(root, opts.installed)
const permissions = ['--confirm-open', '--confirm-edit']
const pages = {
  handoff: 'transfer-time.html',
  notes: 'mdn/index.html',
  diff: 'text-diff.html',
  indent: 'text-indentation.html',
}
const services = new Map()
async function generate(name) {
  if (services.has(name)) return services.get(name)
  const path = opts.target ? resolve(opts.target) : resolve(opts.apps, pages[name])
  const assets = opts.target ? opts.asset : name === 'notes' ? ['index.js', 'style.css'] : []
  const directory = name + '-service'
  console.log('探索网页', path)
  const report = await run(
    'live-explore',
    path,
    ...assets.flatMap((a) => ['--asset', a]),
    '--out',
    directory,
    ...permissions,
    ...(opts.visible ? ['--visible'] : []),
  )
  console.log('验证通过', report.actions.join(' · '))
  const service = { directory, pin: report.pin }
  services.set(name, service)
  return service
}
async function ask(args) {
  const child = spawn(process.execPath, [cli, 'live-agent', ...args, '--trace'], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  const done = new Promise((accept, reject) => {
    child.on('error', reject)
    child.on('close', (code) => (code === 0 ? accept() : reject(Error('LIVE_AGENT_EXIT'))))
  })
  createInterface({ input: child.stderr }).on('line', (line) => {
    try {
      const event = JSON.parse(line)
      if (event.type === 'call') console.log('AI →', event.tool, JSON.stringify(event.input))
      if (event.type === 'result')
        console.log(
          '网页 →',
          JSON.stringify(
            event.output.changedValues ??
              event.output.addedLines ??
              event.output.controls.filter((c) => c.value !== undefined).map((c) => c.value),
          ),
        )
    } catch {
      console.error(line)
    }
  })
  await done
}
function note(state, title, body) {
  const lines = state.text.split(/\n+/).map((line) => line.trim())
  const i = lines.indexOf(title)
  assert.ok(i >= 0 && lines[i + 1] === body, 'Expected the submitted note in the list')
  assert.ok(!lines.includes('No notes stored.'))
  assert.ok(state.controls.filter((c) => c.kind === 'text').every((c) => c.value === ''))
}
function verify(mode, { final, other, steps }) {
  assert.ok(steps.length)
  if (mode === 'handoff') {
    assert.ok(final.text.includes('File: 4 GB') && final.text.includes('Speed: 128 Mbps'))
    const minutes = final.text.split('\n').find((line) => /^\d+\.\d+ minutes$/.test(line))
    assert.equal(minutes, '4.3 minutes')
    assert.ok(!goals.handoff.includes(minutes))
    note(other, 'Transfer', minutes)
  } else if (mode === 'notes') note(final, '星空观测', '周六晚记得带望远镜')
  else if (mode === 'diff') {
    assert.deepEqual(
      final.controls.filter((c) => c.kind === 'text').map((c) => c.value),
      ['Gate A', 'Gate B'],
    )
    assert.deepEqual(final.highlights, [
      { legend: 'Removed', text: 'A' },
      { legend: 'Added', text: 'B' },
    ])
  } else if (mode === 'indent') {
    assert.equal(final.controls.find((c) => c.kind === 'text').value, '> Aurora\n> Night')
    assert.ok(steps.some((s) => s.output.changedValues?.some((c) => c.value === 'Aurora\nNight')))
  }
}
const checks = []
const modes = opts.target ? ['custom'] : opts.mode === 'all' ? Object.keys(goals) : [opts.mode]
for (const mode of modes) {
  const first = await generate(mode)
  const second = mode === 'handoff' ? await generate('notes') : undefined
  const goal = opts.goal ?? goals[mode]
  console.log('任务', goal)
  await ask([
    first.directory,
    '--pin',
    first.pin,
    ...permissions,
    ...(second ? ['--with', second.directory, '--with-pin', second.pin, '--confirm-share'] : []),
    '--goal',
    goal,
    '--model',
    opts.model,
    '--endpoint',
    opts.endpoint,
    '--out',
    mode,
  ])
  const result = await read(mode + '/session.json')
  console.log('AI 回答', result.answer)
  if (result.pendingForms?.length) console.log('表单仍有可用提交按钮，请核对是否需要保留草稿。')
  if (!opts.goal) verify(mode, result)
  checks.push({ mode, tools: result.steps.map((s) => s.tool), stateVerified: !opts.goal })
  console.log(opts.goal ? '已保存界面和调用记录，请核对自选目标' : '应用回读通过', join(root, mode))
}
await save('checks.json', { model: opts.model, checks })
