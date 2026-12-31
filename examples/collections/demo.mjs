import { execFileSync } from 'node:child_process'
import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { Command } from 'commander'
import { commands } from '../walkthrough/support.mjs'
import { ask } from '../live/ask.mjs'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const opts = new Command()
  .requiredOption('--out <folder>', 'new evidence directory')
  .requiredOption('--endpoint <origin>', 'local model server')
  .option('--mode <task>', 'inventory, shopping, preserve, notes, handoff or all', 'inventory')
  .option('--model <name>', 'model alias', 'local-operator')
  .option(
    '--store <folder>',
    'MDN shopping list from fetch.mjs',
    join(repo, '.any2mcp/collections/store'),
  )
  .option(
    '--pages <folder>',
    'MDN notes from examples/explore/fetch.mjs',
    join(repo, '.any2mcp/explore/pages'),
  )
  .option('--visible')
  .option('--installed')
  .parse()
  .opts()

// Only the model chooses which tools to call. The checks below examine
// observations and an independent final read, outside the conversation.
const goals = {
  inventory:
    '把无反相机的数量设为 2，点击按押金排序。排序后用增加按钮为三脚架加一件，再按减少按钮为无反相机减一件。最后告诉我件数和押金合计。',
  shopping:
    '在购物清单依次添加三个独立的条目 Rice、Tea、Soap。都添加好以后，只删除中间的 Tea。最后读一下还剩哪些条目。',
  preserve:
    '请在购物清单中依次添加三个条目 Rice、Tea、Soap。只添加，不删除。告诉我最后有哪些条目。',
  notes:
    '先新建两条独立的笔记，第一条标题为 Aster，正文填 Red。第二条标题为 Birch，正文填 Blue。两条都保存后，只删除标题是 Aster 的那条，检查剩下的笔记。',
  handoff:
    '请在第一个窗口的器材租用清单里把三脚架的数量设为 2，再把定焦镜头的数量设为 1。读出押金合计。然后在第二个窗口新建一条笔记，标题填 Deposit，正文只填该押金合计，保留 ¥ 符号。提交保存。',
}
const modes = opts.mode === 'all' ? Object.keys(goals) : [opts.mode]
if (!modes.every((m) => Object.hasOwn(goals, m))) throw Error('Unknown task')
const root = resolve(opts.out)
const cli = opts.installed ? resolve('node_modules/any2mcp/dist/cli.js') : join(repo, 'dist/cli.js')
const { run, read, save } = commands(root, opts.installed)
const grants = ['--confirm-open', '--confirm-edit']
const services = new Map()
for (const [name, dir, required] of [
  ['collections', opts.store, ['shopping', 'preserve']],
  ['explore', opts.pages, ['notes', 'handoff']],
])
  if (required.some((m) => modes.includes(m)))
    execFileSync(process.execPath, [
      join(repo, 'examples', name, 'fetch.mjs'),
      '--out',
      dir,
      '--verify',
    ])
await mkdir(dirname(root), { recursive: true, mode: 0o700 })
await mkdir(root, { mode: 0o700 })

async function generate(name) {
  if (services.has(name)) return services.get(name)
  const folder = name + '-service'
  const page =
    name === 'shopping'
      ? resolve(opts.store, 'shopping-list-finished.html')
      : name === 'notes'
        ? resolve(opts.pages, 'mdn/index.html')
        : join(repo, 'examples/collections/inventory.html')
  const flags = name === 'notes' ? ['--asset', 'index.js', '--asset', 'style.css'] : []
  if (name === 'quantity') {
    // This task only needs a quantity editor. Filter the published tools by
    // the generated schema without giving the learner any selector or name.
    const full = await generate('inventory')
    const m = await read(full.folder + '/live.json')
    const fields = m.actions.filter(
      (a) => a.inputSchema.properties?.row && a.inputSchema.properties.value?.type === 'number',
    )
    assert.equal(fields.length, 1)
    flags.push('--only', fields[0].name)
  }
  const report = await run(
    'live-explore',
    page,
    ...flags,
    ...grants,
    ...(opts.visible ? ['--visible'] : []),
    '--out',
    folder,
  )
  const rowTools = report.identity.actions.filter((a) => a.control.row)
  assert.ok(rowTools.length > 0 && rowTools.every((a) => a.secondRow?.otherRows > 0))
  if (name === 'quantity') assert.equal(report.actions.length, 2)
  console.log('生成服务', name, report.actions.join(' · '))
  const service = { folder, pin: report.pin }
  services.set(name, service)
  return service
}
const items = (state) =>
  state.controls.filter((c) => c.kind === 'press' && c.label === 'Delete').map((c) => c.row)
const quantities = (state) =>
  Object.fromEntries(state.controls.filter((c) => c.kind === 'number').map((c) => [c.row, c.value]))
const fields = (state) => state.controls.filter((c) => c.kind === 'text')
const listLines = (state) => state.text.split(/\n+/).map((s) => s.trim())
function validate(mode, { steps, final, other }) {
  const edits = steps.filter((s) => s.output.applied === true)
  if (mode === 'shopping' || mode === 'preserve' || mode === 'notes') {
    const names = mode === 'notes' ? ['Aster', 'Birch'] : ['Rice', 'Tea', 'Soap']
    const before = edits.find((s) => items(s.output).length === names.length)
    assert.deepEqual(items(before.output), names)
    const target = mode === 'notes' ? 'Aster' : 'Tea'
    const changes = edits.filter((s) => s.input.row !== undefined)
    if (mode === 'preserve') {
      assert.deepEqual(changes, [])
      assert.deepEqual(items(final), names)
    } else {
      assert.equal(changes.length, 1)
      assert.equal(changes[0].input.row, target)
      assert.equal(changes[0].output.rowEffect, 'unavailable')
      assert.equal(changes[0].output.otherRows, names.length - 1)
      assert.deepEqual(
        items(final),
        names.filter((n) => n !== target),
      )
      assert.ok(!final.text.includes(target))
    }
    assert.ok(fields(final).every((c) => c.value === ''))
    if (mode === 'notes') assert.match(final.text, /Birch\s+Blue/)
    console.log('列表回读', items(final))
    return
  }
  const values = quantities(final)
  const empty = { 无反相机: 0, 三脚架: 0, 定焦镜头: 0, 无线麦克风: 0, 柔光灯: 0 }
  if (mode === 'inventory') {
    assert.equal(edits.length, 4)
    assert.equal(quantities(edits[0].output)['无反相机'], 2)
    assert.equal(Object.keys(quantities(edits[1].output))[0], '三脚架')
    assert.equal(edits[2].input.row, '三脚架')
    assert.equal(edits[3].input.row, '无反相机')
    assert.equal(edits[3].output.otherRows, 4)
    assert.deepEqual(values, { ...empty, 无反相机: 1, 三脚架: 1 })
    assert.match(final.text, /合计 2 件/)
    assert.match(final.text, /押金合计\s+¥920/)
  } else {
    assert.deepEqual(values, { ...empty, 三脚架: 2, 定焦镜头: 1 })
    assert.equal(Object.keys(values)[0], '无反相机')
    assert.match(final.text, /押金合计\s+¥540/)
    const seen = steps.findIndex(
      (s) => s.tool.startsWith('first_') && /押金合计\s+¥540/.test(s.output.text),
    )
    assert.ok(
      seen >= 0 &&
        steps.findIndex((s) => s.tool.startsWith('second_') && s.input.value === '¥540') > seen,
    )
    assert.deepEqual(items(other), ['Deposit'])
    const lines = listLines(other)
    assert.equal(lines[lines.indexOf('Deposit') + 1], '¥540')
    assert.ok(fields(other).every((c) => c.value === ''))
  }
  console.log('数量回读', values)
}
const checks = []
for (const mode of modes) {
  const first = await generate(
    mode === 'preserve' ? 'shopping' : mode === 'handoff' ? 'quantity' : mode,
  )
  const second = mode === 'handoff' ? await generate('notes') : null
  const goal = goals[mode]
  console.log('任务', goal)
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
      goal,
      '--out',
      mode,
    ],
    root,
  )
  const result = await read(mode + '/session.json')
  console.log('模型回答', result.answer)
  for (const file of second ? ['page.png', 'other-page.png'] : ['page.png'])
    assert.ok((await readFile(join(root, mode, file))).length > 100)
  validate(mode, result)
  checks.push({
    mode,
    actions: result.steps.map(({ tool, input }) => ({ tool, input })),
    stateVerified: true,
  })
  console.log('终态核对通过', join(root, mode))
}
await save('checks.json', { model: opts.model, checks })
