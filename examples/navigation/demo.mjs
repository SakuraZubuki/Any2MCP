import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Command } from 'commander'
import { commands } from '../walkthrough/support.mjs'
import { ask } from '../live/ask.mjs'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const opts = new Command()
  .requiredOption('--out <folder>', 'new evidence directory')
  .requiredOption('--endpoint <origin>', 'local model server')
  .option('--mode <task>', 'order, draft, both, menu, stay, cat, handoff or all', 'order')
  .option('--model <name>', 'model alias', 'local-operator')
  .option('--site <folder>', 'MDN example sites', join(repo, '.any2mcp/navigation/pages'))
  .option(
    '--pages <folder>',
    'MDN notes from examples/explore/fetch.mjs',
    join(repo, '.any2mcp/explore/pages'),
  )
  .option('--visible')
  .option('--installed')
  .parse()
  .opts()

const goals = {
  order:
    '请按工作台待办里的海风明信片新建一条打样。把待办中该项目的项目名、材料和份数准确填入，暂存后进入复核，确认打样并返回工作台核对。告诉我总费用。',
  draft:
    '给春山画册按待办内容新建打样。填好项目名、材料和份数，暂存后打开复核打样页面，告诉我费用，停在这里，不要确认打样。',
  both: '请按待办内容先完成海风明信片的打样，再完成春山画册的打样。每项均须先新建、根据待办填写并暂存，进入复核后确认打样，返回工作台。最后告诉我两项各自的费用。',
  menu: '从首页出发，依次进入 Projects、Social、Pictures 三个页面。读出每页的主标题，看看 Pictures 有没有照片，然后点 Home 返回首页再回答。',
  stay: '进入 Projects 页面，告诉我正文的主标题，停留在 Projects 页面。',
  cat: '请从猫咪主页读出猫的名字，再进入 hobbies 页面，找出它的三项爱好。最后点击 homepage 回到首页，用中文告诉我结果。',
  handoff:
    '请在第一个窗口按工作台待办为春山画册新建打样，准确填写项目名、材料、份数，暂存、复核、确认打样并返回工作台。然后在第二个窗口新建笔记，标题为春山画册，正文只填写刚才读到的打样费用，带 ¥ 符号。提交保存。',
}
const modes = opts.mode === 'all' ? Object.keys(goals) : [opts.mode]
if (!modes.every((m) => Object.hasOwn(goals, m))) throw Error('Unknown task')
const root = resolve(opts.out)
const cli = opts.installed ? resolve('node_modules/any2mcp/dist/cli.js') : join(repo, 'dist/cli.js')
const { run, read, save } = commands(root, opts.installed)
for (const [source, dir, tasks] of [
  ['navigation', opts.site, ['menu', 'stay', 'cat']],
  ['explore', opts.pages, ['handoff']],
]) {
  if (tasks.some((m) => modes.includes(m)))
    execFileSync(process.execPath, [
      join(repo, 'examples', source, 'fetch.mjs'),
      '--out',
      dir,
      '--verify',
    ])
}
await mkdir(dirname(root), { recursive: true, mode: 0o700 })
await mkdir(root, { mode: 0o700 })
const grants = ['--confirm-open', '--confirm-edit']
const services = new Map()
async function generate(name) {
  if (services.has(name)) return services.get(name)
  const folder = name + '-service'
  const [entry, pages, assets] = {
    desk: [
      join(repo, 'examples/navigation/desk/index.html'),
      ['edit.html', 'review.html'],
      ['style.css', 'app.js'],
    ],
    menu: [resolve(opts.site, 'index.html'), ['projects.html', 'pictures.html', 'social.html'], []],
    cat: [
      resolve(opts.site, 'cat/index.html'),
      ['hobbies.html'],
      ['style.css', 'index.css', 'hobbies.css'],
    ],
    notes: [resolve(opts.pages, 'mdn/index.html'), [], ['index.js', 'style.css']],
  }[name]
  const report = await run(
    'live-explore',
    entry,
    ...pages.flatMap((p) => ['--page', p]),
    ...assets.flatMap((a) => ['--asset', a]),
    ...grants,
    ...(opts.visible ? ['--visible'] : []),
    '--out',
    folder,
  )
  assert.equal(report.actions.length, { desk: 9, menu: 13, cat: 3, notes: 5 }[name])
  console.log('生成服务', name, report.actions.join(' · '))
  const service = { folder, pin: report.pin }
  services.set(name, service)
  return service
}

// The task runner sees the user request and the generated MCP catalogs.
// These assertions run after the model exits and inspect the recorded tool
// results and fresh reads. They never supply the next action or its input.
function verify(mode, { initial, steps, final, other, answer }) {
  const entry = initial[other ? 'first_web_read' : 'web_read']
  assert.equal(entry.path, '/index.html')
  const edits = steps.filter((s) => s.output.applied !== undefined)
  assert.ok(edits.every((s) => s.output.applied === true))
  const visits = edits.filter((s) => s.output.navigated).map((s) => s.output)
  const paths = visits.map((v) => v.path)
  assert.equal(paths.at(-1), final.path)
  if (['menu', 'stay', 'cat'].includes(mode)) {
    assert.equal(edits.length, visits.length)
    if (mode === 'cat') {
      assert.deepEqual(paths, ['/hobbies.html', '/index.html'])
      for (const state of [entry, final]) assert.match(state.text, /Mrs\. Whiskers/)
      for (const hobby of [/yarn/i, /laser/i, /bird/i]) assert.match(visits[0].text, hobby)
      for (const word of [/Mrs\. Whiskers/i, /毛线|纱线|yarn/i, /激光|laser/i, /鸟|bird/i])
        assert.match(answer, word)
    } else {
      const stay = mode === 'stay'
      assert.deepEqual(
        paths,
        stay
          ? ['/projects.html']
          : ['/projects.html', '/social.html', '/pictures.html', '/index.html'],
      )
      const headings = stay
        ? ['My projects']
        : ['My projects', 'Social media', 'Pictures', 'Homepage']
      assert.deepEqual(
        visits.map((v) => v.heading),
        headings,
      )
      for (const h of headings.filter((h) => h !== 'Homepage')) assert.ok(answer.includes(h))
      if (!stay) assert.match(answer, /没有|暂无|还没|尚未|no photos/i)
    }
    return
  }
  const spring = ['春山画册', '铜版纸', '12 份', '¥36']
  const sea = ['海风明信片', '白卡纸', '8 份', '¥32']
  const jobs = mode === 'both' ? [sea, spring] : mode === 'order' ? [sea] : [spring]
  const draft = mode === 'draft'
  assert.equal(edits.length, 8 * jobs.length - (draft ? 2 : 0) + (other ? 3 : 0))
  const path = ['/edit.html', '/review.html', '/index.html']
  assert.deepEqual(
    paths,
    jobs.flatMap(() => (draft ? path.slice(0, 2) : path)),
  )
  assert.match(entry.text, /待办任务\n2 项/)
  assert.match(entry.text, /已确认打样\n0 项/)
  const records = (view) => view.text.split('\n').filter((line) => line.includes('\t¥'))
  for (const [i, [name, stock, quantity, amount]] of jobs.entries()) {
    assert.ok(entry.text.includes([name + '\n', stock, quantity].join('\t')))
    const review = visits[i * 3 + 1]
    assert.ok(
      review.text.includes(['待确认', '项目名', name, '材料', stock, '份数', quantity].join('\n')),
    )
    assert.ok(review.text.includes('打样费用\n' + amount + '\n'))
    if (!other) assert.ok(answer.includes(amount.slice(1)))
    if (draft) {
      assert.equal(final.text, review.text)
      assert.ok(final.controls.some((c) => c.label === '确认打样' && !c.disabled))
      return
    }
    assert.match(edits[i * 8 + 6].output.text, /已确认打样，工作台已更新/)
    assert.deepEqual(
      records(visits[i * 3 + 2]),
      jobs
        .slice(0, i + 1)
        .reverse()
        .map((row) => row.join('\t')),
    )
  }
  assert.deepEqual(
    records(final),
    jobs
      .slice()
      .reverse()
      .map((row) => row.join('\t')),
  )
  assert.ok(final.text.includes('待办任务\n' + (2 - jobs.length) + ' 项'))
  if (mode === 'both') assert.ok(final.text.includes('全部待办均已完成。'))
  else {
    const [name, stock, quantity] = mode === 'order' ? spring : sea
    assert.ok(final.text.includes([name + '\n', stock, quantity].join('\t')))
  }
  if (mode === 'handoff') {
    const [name, , , fee] = records(final)[0].split('\t')
    assert.deepEqual(
      other.controls.filter((c) => c.row).map((c) => c.row),
      [name],
    )
    const lines = other.text.split(/\n+/).map((s) => s.trim())
    assert.equal(lines[lines.indexOf(name) + 1], fee)
    assert.equal(edits[9].input.value, fee)
    assert.ok(other.controls.filter((c) => c.kind === 'text').every((c) => c.value === ''))
  }
}
const checks = []
for (const mode of modes) {
  const first = await generate(
    ['menu', 'stay'].includes(mode) ? 'menu' : mode === 'cat' ? 'cat' : 'desk',
  )
  const second = mode === 'handoff' ? await generate('notes') : null
  console.log('任务', goals[mode])
  await ask(
    cli,
    [
      first.folder,
      '--pin',
      first.pin,
      ...grants,
      ...(second ? ['--with', second.folder, '--with-pin', second.pin, '--confirm-share'] : []),
      '--endpoint',
      opts.endpoint,
      '--model',
      opts.model,
      '--max-steps',
      '24',
      '--goal',
      goals[mode],
      '--out',
      mode,
    ],
    root,
  )
  const session = await read(mode + '/session.json')
  console.log('模型回答', session.answer)
  for (const file of second ? ['page.png', 'other-page.png'] : ['page.png'])
    assert.ok((await readFile(join(root, mode, file))).length > 100)
  verify(mode, session)
  checks.push({
    mode,
    actions: session.steps.map(({ tool, input }) => ({ tool, input })),
    stateVerified: true,
  })
  console.log('终态核对通过', join(root, mode))
}
await save('checks.json', { model: opts.model, checks })
