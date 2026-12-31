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
  .option('--mode <task>', 'multi, draft, again, reset, handoff or all', 'multi')
  .option('--model <name>', 'model alias', 'local-operator')
  .option('--dialogs <folder>', 'MDN dialog page', join(repo, '.any2mcp/dialogs/pages'))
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
  multi:
    '先把落日民谣的负责人改为顾言，场地改为小剧场并保存。然后编辑春日序曲的负责人，填入乔远，再点取消。核对两条排期。',
  draft: '打开星光合唱的编辑窗口，把负责人填成安然。保留草稿，停留在弹窗中，不要保存也不要取消。',
  again: '把喜欢的动物改成 Red panda 并确认。然后重新打开对话框，查看当前选中的值，停在这里。',
  reset:
    '先选择 Spider monkey 并点 Confirm，再次打开后改选 Brine shrimp 并点 Cancel。最后重新打开，读出当前选项，保持对话框打开。',
  handoff:
    '只编辑一次弦乐四重奏。把场地改到排练厅并保存。从保存后的表格直接读取弦乐四重奏的负责人，不要再打开编辑窗口。然后在第二个窗口新建一条笔记，标题填弦乐四重奏，正文只填该负责人姓名，提交保存。',
}
const modes = opts.mode === 'all' ? Object.keys(goals) : [opts.mode]
if (!modes.every((m) => Object.hasOwn(goals, m))) throw Error('Unknown task')
const root = resolve(opts.out)
const cli = opts.installed ? resolve('node_modules/any2mcp/dist/cli.js') : join(repo, 'dist/cli.js')
const { run, read, save } = commands(root, opts.installed)
for (const [source, dir, tasks] of [
  ['dialogs', opts.dialogs, ['again', 'reset']],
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
  const page =
    name === 'schedule'
      ? join(repo, 'examples/dialogs/schedule.html')
      : name === 'mdn'
        ? resolve(opts.dialogs, 'index.html')
        : resolve(opts.pages, 'mdn/index.html')
  const assets = name === 'notes' ? ['--asset', 'index.js', '--asset', 'style.css'] : []
  const report = await run(
    'live-explore',
    page,
    ...assets,
    ...grants,
    ...(opts.visible ? ['--visible'] : []),
    '--out',
    folder,
  )
  if (name === 'schedule') {
    const actions = report.identity.actions
    assert.equal(actions.find((a) => a.control.row)?.secondRow?.rowEffect, 'opened')
    assert.deepEqual(
      actions
        .filter((a) => a.secondDialog)
        .map((a) => a.dialogEffect)
        .sort(),
      ['unchanged', 'updated'],
    )
  }
  console.log('生成服务', name, report.actions.join(' · '))
  const service = { folder, pin: report.pin }
  services.set(name, service)
  return service
}

// These checks have no access to the model while it controls the applications.
// Compare actual application values, ordered effects and an independent read.
const value = (view, label) => view.controls.find((c) => c.label === label)?.value
const table = (state) =>
  state.text
    .split('\n')
    .filter((line) => /^\d\d:\d\d\t/.test(line))
    .map((line) => line.split('\t').slice(1, 4))
const baseline = [
  ['春日序曲', '林青', '主舞台'],
  ['弦乐四重奏', '陈雨', '小剧场'],
  ['落日民谣', '赵宁', '露台'],
  ['星光合唱', '周岚', '主舞台'],
]
function verify(mode, { initial, steps, final, other, pendingDialogs, answer }) {
  const edits = steps.filter((s) => s.output.applied !== undefined)
  assert.ok(edits.every((s) => s.output.applied === true))
  const transitions = edits.map((s) => s.output.dialogEffect).filter(Boolean)
  if (mode === 'again' || mode === 'reset') {
    const reset = mode === 'reset'
    const expected = reset ? '' : 'Red panda'
    const choices = reset ? ['Spider monkey', 'Brine shrimp'] : ['Red panda']
    assert.deepEqual(
      edits.map((s) => s.tool),
      [
        'web_press_update_details',
        'web_set_favorite_animal',
        'web_press_confirm',
        'web_press_update_details',
        ...(reset
          ? ['web_set_favorite_animal', 'web_press_cancel', 'web_press_update_details']
          : []),
      ],
    )
    const selected = (state) => value(state, 'Favorite animal:')
    assert.deepEqual(
      edits.filter((s) => s.tool === 'web_set_favorite_animal').map((s) => selected(s.output)),
      choices,
    )
    assert.equal(selected(edits[3].output), choices[0])
    assert.equal(selected(final), expected)
    assert.equal(final.dialog.kind, 'native')
    assert.deepEqual(pendingDialogs.web_read, final.dialog)
    assert.match(
      answer,
      reset ? /空|未选|没有选择|无选|blank|empty|none|no (option|selection)/i : /Red panda/i,
    )
    console.log('重新打开后选中', JSON.stringify(selected(final)))
    return
  }
  assert.deepEqual(table(initial[other ? 'first_web_read' : 'web_read']), baseline)
  if (mode === 'draft') {
    assert.deepEqual(transitions, ['opened'])
    assert.equal(edits.length, 2)
    assert.equal(final.dialog.row, '星光合唱')
    assert.equal(value(final, '负责人'), '安然')
    assert.equal(value(final, '场地'), '主舞台')
    assert.deepEqual(pendingDialogs.web_read, final.dialog)
    console.log('草稿仍在弹窗', final.dialog.row, value(final, '负责人'))
    return
  }
  assert.equal(final.dialog, undefined)
  assert.equal(pendingDialogs, undefined)
  const expected = structuredClone(baseline)
  if (mode === 'multi') {
    assert.deepEqual(transitions, ['opened', 'updated', 'opened', 'unchanged'])
    assert.equal(edits.length, 7)
    assert.deepEqual(
      edits.filter((s) => s.output.dialogEffect).map((s) => s.output.row),
      ['落日民谣', '落日民谣', '春日序曲', '春日序曲'],
    )
    assert.equal(edits[3].output.otherRows, 3)
    assert.equal(edits[6].output.otherRows, 3)
    assert.equal(value(edits[5].output, '负责人'), '乔远')
    expected[2] = ['落日民谣', '顾言', '小剧场']
    assert.deepEqual(table(edits[3].output), expected)
  } else {
    assert.deepEqual(transitions, ['opened', 'updated'])
    assert.equal(edits.length, 6)
    assert.equal(edits[2].output.row, '弦乐四重奏')
    assert.equal(edits[2].output.otherRows, 3)
    expected[1][2] = '排练厅'
    const [name, lead] = table(edits[2].output)[1]
    assert.equal(edits[4].input.value, lead)
    assert.deepEqual(
      other.controls.filter((c) => c.row).map((c) => c.row),
      [name],
    )
    const lines = other.text.split(/\n+/).map((s) => s.trim())
    assert.equal(lines[lines.indexOf(name) + 1], lead)
    assert.ok(other.controls.filter((c) => c.kind === 'text').every((c) => c.value === ''))
    console.log('笔记回读', name, lead)
  }
  assert.deepEqual(table(final), expected)
  console.log('排期回读', table(final))
}
const checks = []
for (const mode of modes) {
  const first = await generate(['again', 'reset'].includes(mode) ? 'mdn' : 'schedule')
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
