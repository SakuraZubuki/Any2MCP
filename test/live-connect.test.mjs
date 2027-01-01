import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

// Isolate the interactive wrapper. No application, model or GUI is needed.
const approval = 'a'.repeat(64)
const edit = ['--confirm-edit', '--approve-visible', approval]
async function desktopPreview(t, override = {}, proposalOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-connect-window-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const installed = join(dir, 'node_modules/any2mcp/dist')
  await mkdir(installed, { recursive: true })
  if (proposalOptions.preview?.documentProposal?.guard?.header)
    await symlink(new URL('../dist/live', import.meta.url), join(installed, 'live'), 'junction')
  await symlink(resolve('node_modules/commander'), join(dir, 'node_modules/commander'), 'junction')
  await copyFile(resolve('examples/live/connect.mjs'), join(dir, 'connect.mjs'))
  await copyFile(resolve('examples/live/ask.mjs'), join(dir, 'ask.mjs'))
  await writeFile(
    join(dir, 'local.mjs'),
    `import { appendFileSync } from 'node:fs'
    appendFileSync('calls', JSON.stringify(process.argv.slice(2)) + '\\n')`,
  )
  await mkdir(join(dir, 'Board.app'))
  await writeFile(join(dir, 'index.html'), '<title>Test</title>')
  await writeFile(
    join(installed, 'cli.js'),
    `const fs = require('node:fs')
    const args = process.argv.slice(2)
    fs.appendFileSync('calls', JSON.stringify(args) + '\\n')
    if (args[0] === 'live-agent') {
      if (${!!proposalOptions.failAgent}) process.exit(1)
      const out = args[args.indexOf('--out') + 1]
      fs.mkdirSync(out)
      fs.writeFileSync(require('node:path').join(out, 'session.json'),
        JSON.stringify({answer:'操作完成', final:{text:'BLUE RIVER'}}))
      process.exit(0)
    }
    if (args[0] !== 'live-desktop') process.exit(1)
    const candidates = ['North', 'South'].map(group => ({
      name: 'desktop_press_' + group.toLowerCase(),
      title: group + ' › Reset', control: { label: 'Reset', groups: [group], kind: 'press' }
    }))
    if (args.includes('--menu=Review')) candidates.push({
      name: 'desktop_menu_reset', title: 'Review › North › Reset',
      control: { label: 'Reset', groups: ['Review', 'North'], kind: 'menu' }
    })
    if (args.includes('--menu=窗口 工具')) candidates.push({
      name: 'desktop_menu_south_reset', title: '窗口 工具 › South › Reset',
      control: { label: 'Reset', groups: ['窗口 工具', 'South'], kind: 'menu', role: 'MENU_ITEM' }
    })
    const menus = args.some(a => a === '--menus' || a.startsWith('--menu=')) ? ['Review','窗口 工具'] : undefined
    const image = args.includes('--linux-image') ? args[args.indexOf('--linux-image')+1] : undefined
    const { proposal, published = proposal, windowApproval = '${approval}', extra, evidence, fieldProposal, fieldEvidence, probe = {}, effectNames = ['desktop_effect_press_next'], preview = {}, service = {} } = ${JSON.stringify(proposalOptions)}
    const operationMode = args.includes('--discover-operations')
    const approved = operationMode && args.includes('--approve-operations')
    const operations = approved && proposal.kind !== 'editor'
      ? (proposal.kind === 'rgb' ? ['desktop_rgb_to_hex'] : ['desktop_add','desktop_subtract']).map(name=>({name}))
      : undefined
    const textOperation = args.includes('--learn-text') ? {resource:'live://session/export/txt'} : undefined
    const textOperations = args.includes('--discover-text') || (approved && proposal.kind === 'editor')
      ? ['desktop_uppercase','desktop_lowercase'].map(name=>({name,plan:[],resource:'live://session/export/txt'}))
      : undefined
    const actions = ['desktop_read']
    const effects = args.includes('--discover-effects')
      ? {operations:effectNames.map(name=>({name}))} : undefined
    const form = args.includes('--discover-form') ? published : undefined
    const applying = args.includes('--apply-suggestions')
    const fields = args.includes('--discover-fields')
    const probing = args.includes('--approve-fields')
    const editing = args.includes('--confirm-edit') && !probing
    if (editing || probing) fs.mkdirSync(args[4], { recursive: true })
    const auto = args.includes('--approve-task')
    const task = editing && (args.includes('--learn-task') || args.includes('--discover-task'))
      ? {name:'desktop_task_quote'} : undefined
    if (task && args.includes('--discover-task')) Object.assign(task, {
      search:{attempts:[{},{}]}, verification:{repeat:true},
      plan:{steps:[{kind:'fixed',tool:auto ? proposal.controls[0].name : args[args.indexOf('--allow-tool')+1]}]}
    })
    if (task) actions.push(task.name)
    if (textOperation) actions.push('desktop_uppercase')
    if (textOperations) actions.push(...textOperations.map(o=>o.name))
    if (operations) actions.push(...operations.map(o=>o.name))
    if (effects) actions.push(...effectNames)
    if (form) actions.push(form.name)
    if (applying) actions.push(...proposal.plans.map(p=>p.name))
    if (editing && extra) actions.push(extra)
    console.log(JSON.stringify({pin:'${approval}', edit:editing, actions,
      ...(!editing && args.includes('--suggest-effects') ? {effectProposal:proposal,...preview} : {}),
      ...(!editing && args.includes('--suggest-form') ? {formProposal:proposal,...preview} : {}),
      ...(!editing && args.includes('--suggest') ? {suggestions:proposal,...preview} : {}),
      taskProposal: !editing && args.includes('--discover-task') ? proposal : undefined,
      operationProposal: !editing && operationMode ? proposal : undefined,
      identity:{approval:editing ? windowApproval : '${approval}',candidates,menus,image,task,textOperation,textOperations,
        operations, effects, form, operationProposal: approved ? published : undefined,
        ...(applying ? {batch:evidence, suggestions:published} : {}),
        taskProposal: auto ? published : undefined,
        ...${JSON.stringify(override)}},
      ...(fields ? {fieldProposal,...(probing ? {fieldEvidence,suggestions:proposal,...probe} : preview)} : {}),
      ...(editing ? service : ['--auto','--auto-document','--discover-settings','--discover-stepper','--discover-choice'].some(flag=>args.includes(flag)) ? preview : {})}))`,
  )
  return async (input, flags, target = 'Board.app', localModel = true) => {
    const file = join(dir, 'calls')
    await writeFile(file, '')
    const result = spawnSync(process.execPath, ['connect.mjs', target, '--installed', ...flags], {
      cwd: dir,
      env: {
        HOME: dir,
        PATH: dir,
        ...(localModel && {
          ANY2MCP_MODEL_FILE: 'fixture.gguf',
          ANY2MCP_MODEL_SHA256: 'a'.repeat(64),
        }),
      },
      input,
      encoding: 'utf8',
      timeout: 10000,
    })
    const calls = (await readFile(file, 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
    const agent = ['--agent', 'live-agent'].includes(calls.at(-1)?.[0]) ? calls.pop() : []
    for (const args of calls) {
      assert.equal(args[0], 'live-desktop')
      if (target.startsWith('/usr/bin/')) assert.equal(args[1], target)
      assert.deepEqual(args.slice(2, 4), ['--confirm-open', '--out'])
    }
    const service = calls.find(
      (args) => args.includes('--confirm-edit') && !args.includes('--approve-fields'),
    )?.[4]
    const published = !!service && existsSync(service)
    return {
      ...result,
      agent,
      grants: calls.map((args) => args.slice(5)),
      published,
      service,
    }
  }
}

test('connect desktop passes only the explicit Linux image grant through preview, trials and agent', async (t) => {
  const run = await desktopPreview(t)
  const id = 'sha256:' + 'f03c'.repeat(16)
  const flags = ['--linux-image', id]
  const target = '/usr/bin/7Board+demo_v1.2-test'
  const cancel = await run('\n', flags, target)
  assert.equal(cancel.status, 0, cancel.stderr)
  assert.deepEqual(cancel.grants, [])
  const notice = cancel.stdout.split('输入 OPEN')[0]
  assert.ok(notice.includes(id) && notice.includes(target))
  assert.match(notice, /断网.*不挂载宿主.*不拉取镜像/)

  const declined = await run('OPEN\n1\n\n', flags, target)
  assert.equal(declined.status, 0, declined.stderr)
  assert.deepEqual(declined.grants, [flags])
  assert.match(declined.stdout, /输入 TRIAL/)
  const result = await run('OPEN\n2\nTRIAL\n执行操作\n', flags, target)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.grants, [
    flags,
    [...flags, ...edit, '--allow-tool', 'desktop_press_south', '--confirm-trials'],
  ])
  assert.ok(result.agent.includes('--confirm-edit'))
  const i = result.agent.indexOf('--linux-image')
  assert.deepEqual(result.agent.slice(i, i + 2), flags)
  const noModel = await run('OPEN\n\n读取\n', ['--window'], 'Board.app', false)
  assert.equal(noModel.status, 0, noModel.stderr)
  assert.deepEqual(noModel.agent, [])
  assert.match(noModel.stdout, /未指定本机模型.*mcp\.json/)
  assert.doesNotMatch(noModel.stdout, /输入任务让/)
  const local = await run('OPEN\n\n读取\n', ['--window'])
  assert.equal(local.status, 0, local.stderr)
  assert.ok(local.agent.includes('--agent') && !local.agent.includes('--linux-image'))
})

test('connect desktop rejects ambiguous image IDs, host paths and non-Linux options before OPEN', async (t) => {
  const run = await desktopPreview(t)
  const id = 'sha256:' + 'e'.repeat(64)
  const target = '/usr/bin/Board'
  const reject = async (app, image, ...extra) => {
    const rejected = await run('OPEN\n', ['--linux-image=' + image, ...extra], app)
    assert.notEqual(rejected.status, 0)
    assert.deepEqual(rejected.grants, [])
    assert.doesNotMatch(rejected.stdout, /输入 OPEN/)
    assert.doesNotMatch(rejected.stderr, /ENOENT/)
  }
  for (const bad of [
    '',
    'board:latest',
    id.slice(7),
    id.slice(0, -1),
    id + '0',
    'sha256:' + 'E'.repeat(64),
  ])
    await reject(target, bad)
  for (const bad of [
    'Board.app',
    'index.html',
    target + '.app',
    target + '.html',
    '/bin/Board',
    'usr/bin/Board',
    '/usr/bin/x/../Board',
    '/usr/bin/.board',
    '/usr/bin/' + 'a'.repeat(121),
    target + ' --arg',
  ])
    await reject(bad, id)
  for (const opts of [['--headless'], ['--asset', 'a.js'], ['--page', 'a.html']])
    await reject(target, id, ...opts)
})

// The mock only records arguments. No real desktop program is executed.
test(
  'connect desktop on Linux previews first and trials the exact controls in user order',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const run = await desktopPreview(t)
    const app = '/usr/bin/true'
    const preview = await run('OPEN\n\n\n', [], app)
    assert.equal(preview.status, 0, preview.stderr)
    assert.deepEqual(preview.grants, [[]])
    assert.match(preview.stdout, /Xvfb.*D-Bus.*宿主桌面/)
    assert.match(preview.stdout, /可信程序.*临时目录.*安全沙箱/)
    assert.doesNotMatch(preview.stdout, /输入 TRIAL/)
    for (const answer of ['', 'TEST']) {
      const denied = await run('OPEN\n1\n' + answer + '\n', [], app)
      assert.equal(denied.status, 0, denied.stderr)
      assert.deepEqual(denied.grants, [[]])
      assert.match(denied.stdout, /输入 TRIAL/)
    }
    const accepted = await run('OPEN\n2 1 2\nTRIAL\n\n', ['--window'], app)
    assert.equal(accepted.status, 0, accepted.stderr)
    assert.match(accepted.stdout, /编号顺序.*后续控件/)
    assert.match(accepted.stdout, /真实执行两轮/)
    assert.match(accepted.stdout, /所选动作.*South › Reset.*North › Reset/)
    assert.deepEqual(accepted.grants, [
      [],
      [
        ...edit,
        '--allow-tool',
        'desktop_press_south',
        '--allow-tool',
        'desktop_press_north',
        '--confirm-trials',
      ],
    ])
  },
)

test(
  'connect desktop on Linux rejects command strings, scripts, ambiguous paths and foreign options',
  { skip: process.platform !== 'linux' },
  async (t) => {
    const run = await desktopPreview(t)
    const app = '/usr/bin/true'
    const rejected = async (path, ...flags) => {
      const result = await run('OPEN\n', flags, path)
      assert.notEqual(result.status, 0)
      assert.deepEqual(result.grants, [])
      assert.doesNotMatch(result.stdout, /输入 OPEN/)
      return result.stderr
    }
    for (const path of [
      '../../usr/bin/true',
      '/bin/true',
      '/usr/bin/../bin/true',
      app + ' --help',
      app + ' && echo ok',
    ])
      await rejected(path)
    const script = '/usr/bin/ldd'
    if ((await readFile(script, 'utf8').catch(() => '')).startsWith('#!'))
      assert.match(await rejected(script), /ELF.*脚本/)
    await rejected(app, '--page', 'info.html')
    await rejected(app, '--asset', 'app.js')
    await rejected(app, '--headless')
  },
)

const image = ['--linux-image', 'sha256:' + 'f0'.repeat(32)]
for (const [host, target, grant] of [
  ['installed Linux executable', '/usr/bin/true', []],
  ['explicit Linux image', '/usr/bin/Board', image],
]) {
  test(
    'connect desktop scopes menus and trials for an ' + host,
    { skip: !grant.length && process.platform !== 'linux' },
    async (t) => {
      const run = await desktopPreview(t)
      const roots = await run('OPEN\n\n\n', [...grant, '--menus'], target)
      assert.equal(roots.status, 0, roots.stderr)
      assert.match(roots.stdout, /Review.*窗口 工具/)
      assert.doesNotMatch(roots.stdout, /Review ›|窗口 工具 ›|TRIAL|应用声明/)
      assert.deepEqual(roots.grants, [[...grant, '--menus']])

      const flags = [...grant, '--menu', '窗口 工具', '--menu', 'Review']
      const scope = [...grant, '--menu=窗口 工具', '--menu=Review']
      const declined = await run('OPEN\n4\nTEST\n', flags, target)
      assert.equal(declined.status, 0, declined.stderr)
      assert.match(declined.stdout, /输入 TRIAL/)
      assert.deepEqual(declined.grants, [scope])
      const accepted = await run('OPEN\n4 1\nTRIAL\n\n', flags, target)
      assert.equal(accepted.status, 0, accepted.stderr)
      assert.match(accepted.stdout, /Review › North › Reset/)
      assert.match(accepted.stdout, /所选动作.*窗口 工具 › South › Reset.*North › Reset/)
      assert.deepEqual(accepted.grants, [
        scope,
        [
          ...scope,
          ...edit,
          '--allow-tool',
          'desktop_menu_south_reset',
          '--allow-tool',
          'desktop_press_north',
          '--confirm-trials',
        ],
      ])
    },
  )
}

test('connect desktop rejects conflicting or ambiguous menu scopes before any trial', async (t) => {
  const target = '/usr/bin/Board'
  const run = await desktopPreview(t)
  for (const flags of [
    ['--menus', '--menu', 'Review'],
    ['--menu', 'Café', '--menu', 'Cafe\u0301'],
    ['--menu', ' Review'],
  ]) {
    const result = await run('OPEN\n', [...image, ...flags], target)
    assert.notEqual(result.status, 0)
    assert.deepEqual(result.grants, [])
    assert.doesNotMatch(result.stdout, /输入 OPEN/)
  }
  const leaf = {
    name: 'desktop_menu_reset',
    title: 'Review › Reset',
    control: { kind: 'menu', groups: ['Review'], label: 'Reset' },
  }
  const unexpected = await desktopPreview(t, { candidates: [leaf] })
  const denied = await unexpected('OPEN\n1\nTRIAL\n', [...image, '--menus'], target)
  assert.notEqual(denied.status, 0)
  assert.deepEqual(denied.grants, [[...image, '--menus']])
  assert.doesNotMatch(denied.stdout, /Review › Reset|输入 TRIAL/)
  for (const override of [
    { menus: ['Review', 'Review'] },
    { menus: ['Other'] },
    { candidates: [leaf, { ...leaf, name: 'desktop_menu_also_reset' }] },
    {
      candidates: [
        leaf,
        { ...leaf, title: 'Review › Clear', control: { ...leaf.control, label: 'Clear' } },
      ],
    },
    { candidates: [{ ...leaf, title: 'Other › Reset' }] },
    {
      candidates: [
        { ...leaf, title: 'Other › Reset', control: { ...leaf.control, groups: ['Other'] } },
      ],
    },
  ]) {
    const preview = await desktopPreview(t, override)
    const denied = await preview('OPEN\n1\nTRIAL\n', [...image, '--menu', 'Review'], target)
    assert.notEqual(denied.status, 0)
    assert.deepEqual(denied.grants, [[...image, '--menu=Review']])
    assert.doesNotMatch(denied.stdout, /输入 TRIAL/)
  }
})

test('connect desktop lists menu roots only on request and limits ordinary controls by tool', async (t) => {
  const run = await desktopPreview(t)
  const html = await run('OPEN\n', ['--menus'], 'index.html')
  assert.notEqual(html.status, 0)
  assert.deepEqual(html.grants, [])
  assert.deepEqual((await run('\n', ['--menu', 'Review'])).grants, [])
  const roots = await run('OPEN\n\n\n', ['--menus'])
  assert.equal(roots.status, 0, roots.stderr)
  assert.deepEqual(roots.grants, [['--menus']])
  assert.match(roots.stdout, /Review.*窗口 工具/)
  assert.doesNotMatch(roots.stdout, /Review › North|TRIAL/)

  for (const [flags, scope] of [
    [['--window'], []],
    [['--menu', 'Review'], ['--menu=Review']],
  ]) {
    const selected = await run('OPEN\n2\n\n', flags)
    assert.equal(selected.status, 0, selected.stderr)
    assert.match(selected.stdout, /South › Reset/)
    assert.doesNotMatch(selected.stdout, /TRIAL/)
    assert.deepEqual(selected.grants, [
      scope,
      [...scope, ...edit, '--allow-tool', 'desktop_press_south'],
    ])
  }
})

test('connect desktop requires explicit trials only for selected menu items', async (t) => {
  const run = await desktopPreview(t)
  const flags = ['--menu', 'Review', '--menu', '窗口 工具']
  const scope = ['--menu=Review', '--menu=窗口 工具']
  const invalid = await run('OPEN\n5\n', flags)
  assert.notEqual(invalid.status, 0)
  assert.deepEqual(invalid.grants, [scope])
  for (const confirmation of ['', 'TEST']) {
    const declined = await run('OPEN\n3\n' + confirmation + '\n', flags)
    assert.equal(declined.status, 0, declined.stderr)
    assert.deepEqual(declined.grants, [scope])
    assert.match(declined.stdout, /Review › North › Reset/)
    assert.match(declined.stdout, /真实执行.*重新启动应用两次/)
    assert.match(declined.stdout, /TRIAL/)
  }
  const accepted = await run('OPEN\n1，3 3\nTRIAL\n\n', flags)
  assert.equal(accepted.status, 0, accepted.stderr)
  assert.deepEqual(accepted.grants, [
    scope,
    [
      ...scope,
      ...edit,
      '--allow-tool',
      'desktop_press_north',
      '--allow-tool',
      'desktop_menu_reset',
      '--confirm-trials',
    ],
  ])
})

const textCandidates = [
  { name: 'desktop_set_text', title: 'Editor', control: { kind: 'multiline', label: 'Editor' } },
  ...['Uppercase', 'Select All', 'Lowercase', 'Invert', 'Trim', 'Duplicate', 'Indent'].map(
    (label, i) => ({
      name: 'desktop_menu_' + ['upper', 'all', 'lower', 'invert', 'trim', 'duplicate', 'indent'][i],
      title: 'Edit › ' + label,
      control: { kind: 'menu', groups: ['Edit'], label },
    }),
  ),
]

test('connect desktop learns text only after an ordered editor and menu selection plus TRIAL', async (t) => {
  const run = await desktopPreview(t, { menus: ['Edit'], candidates: textCandidates })
  const flags = ['--menu', 'Edit', '--learn-text']
  const preview = ['--menu=Edit']
  for (const [target, extra] of [
    ['Board.app', ['--learn-text']],
    ['Board.app', ['--menus', '--learn-text']],
    ['index.html', flags],
  ]) {
    const invalid = await run('OPEN\n', extra, target)
    assert.notEqual(invalid.status, 0)
    assert.deepEqual(invalid.grants, [])
    assert.doesNotMatch(invalid.stdout, /输入 OPEN/)
  }
  for (const selection of ['1', '2 1', '2 3', '1 2 2', '1 3 2 4']) {
    const invalid = await run('OPEN\n' + selection + '\nTRIAL\n', flags)
    assert.notEqual(invalid.status, 0)
    assert.deepEqual(invalid.grants, [preview])
    assert.doesNotMatch(invalid.stdout, /输入 TRIAL/)
  }
  for (const input of ['OPEN\n\n\n', 'OPEN\n1 2\nTEST\n']) {
    const declined = await run(input, flags)
    assert.equal(declined.status, 0, declined.stderr)
    assert.deepEqual(declined.grants, [preview])
    assert.doesNotMatch(declined.stdout, /live:\/\/session/)
  }
  for (const [target, grant, selection, middle] of [
    ['Board.app', [], '1 2', []],
    ['/usr/bin/Board', image, '1 3 2', ['--allow-tool', 'desktop_menu_all']],
  ]) {
    const learned = await run('OPEN\n' + selection + '\nTRIAL\n\n', [...grant, ...flags], target)
    assert.equal(learned.status, 0, learned.stderr)
    assert.match(learned.stdout, /两个样本.*白名单/)
    assert.match(learned.stdout, /只开放合成.*读取.*UTF-8/)
    assert.match(learned.stdout, /可用工具 desktop_read · desktop_uppercase/)
    assert.match(learned.stdout, /live:\/\/session\/export\/txt/)
    assert.deepEqual(learned.grants, [
      [...grant, ...preview],
      [
        ...grant,
        ...preview,
        ...edit,
        '--allow-tool',
        'desktop_set_text',
        ...middle,
        '--allow-tool',
        'desktop_menu_upper',
        '--confirm-trials',
        '--learn-text',
      ],
    ])
  }
})

test('connect desktop limits automatic text discovery to explicitly approved choices in any order', async (t) => {
  const run = await desktopPreview(t, {
    menus: ['Edit'],
    candidates: [
      ...textCandidates,
      { name: 'desktop_set_other', title: 'Other', control: { kind: 'multiline', label: 'Other' } },
      { name: 'desktop_press_ok', title: 'OK', control: { kind: 'press', label: 'OK' } },
      {
        name: 'desktop_set_note',
        title: 'Note',
        control: { kind: 'multiline', label: 'Note', value: 'occupied' },
      },
    ],
  })
  const flags = ['--menu', 'Edit', '--discover-text']
  const preview = ['--menu=Edit']
  for (const [target, extra] of [
    ['Board.app', ['--discover-text']],
    ['Board.app', [...flags, '--menus']],
    ['Board.app', [...flags, '--learn-text']],
    ['index.html', flags],
  ]) {
    const invalid = await run('OPEN\n', extra, target)
    assert.notEqual(invalid.status, 0)
    assert.deepEqual(invalid.grants, [])
    assert.doesNotMatch(invalid.stdout, /输入 OPEN/)
  }
  for (const selection of ['1', '2 3', '1 2 2', '2 9 1', '1 2 10', '2 11', '1 2 3 4 5 6 7 8']) {
    const invalid = await run('OPEN\n' + selection + '\nTRIAL\n', flags)
    assert.notEqual(invalid.status, 0)
    assert.deepEqual(invalid.grants, [preview])
    assert.doesNotMatch(invalid.stdout, /输入 TRIAL|occupied/)
  }
  for (const input of ['OPEN\n\n\n', 'OPEN\n2 1\nTEST\n']) {
    const declined = await run(input, flags)
    assert.equal(declined.status, 0, declined.stderr)
    assert.deepEqual(declined.grants, [preview])
    assert.doesNotMatch(declined.stdout, /live:\/\/session/)
  }
  for (const [target, grant, choices] of [
    ['Board.app', [], [2, 1]],
    ['/usr/bin/Board', image, [4, 3, 7, 1, 6, 5, 2]],
  ]) {
    const result = await run(
      'OPEN\n' + choices.join(' ') + '\nTRIAL\n\n',
      [...grant, ...flags],
      target,
    )
    assert.equal(result.status, 0, result.stderr)
    assert.match(
      result.stdout.split('输入 TRIAL')[0],
      /合成样本.*自动探索.*重新组合.*重复调用.*临时新实例/,
    )
    assert.match(result.stdout, /可用工具 desktop_read · desktop_uppercase · desktop_lowercase/)
    assert.equal(result.stdout.match(/live:\/\/session\/export\/txt/g)?.length, 1)
    assert.deepEqual(result.grants, [
      [...grant, ...preview],
      [
        ...grant,
        ...preview,
        ...edit,
        ...choices.flatMap((i) => ['--allow-tool', textCandidates[i - 1].name]),
        '--confirm-trials',
        '--discover-text',
      ],
    ])
  }
})

const effectFlag = '--discover-effects'
const effectCandidates = [
  { name: 'desktop_press_next', title: 'Next', control: { kind: 'press', label: 'Next' } },
  { name: 'desktop_set_note', title: 'Note', control: { kind: 'text', label: 'Note' } },
  {
    name: 'desktop_set_size',
    title: 'Size',
    control: { kind: 'range', label: 'Size', min: 1, max: 100 },
  },
]

test('connect desktop discovers effects only after OPEN, a field and commands, then TRIAL', async (t) => {
  const run = await desktopPreview(t, { candidates: effectCandidates })
  const flags = [effectFlag]
  const cancelled = await run('TRIAL\n1 2\nTRIAL\n', flags)
  assert.equal(cancelled.status, 0, cancelled.stderr)
  assert.deepEqual(cancelled.grants, [])
  for (const input of ['OPEN\n\n', 'OPEN\n2 1\n\n', 'OPEN\n1 3\nTEST\n']) {
    const declined = await run(input, flags)
    assert.equal(declined.status, 0, declined.stderr)
    assert.deepEqual(declined.grants, [[]])
    assert.doesNotMatch(declined.stdout, /live:\/\/session/)
    assert.deepEqual(declined.agent, [])
  }
  for (const [target, grant, choices] of [
    ['Board.app', [], [1, 2]],
    ['/usr/bin/Board', image, [3, 1]],
  ]) {
    const learned = await run(
      'OPEN\n' + choices.join(' ') + '\nTRIAL\n试算\n',
      [...grant, effectFlag],
      target,
    )
    assert.equal(learned.status, 0, learned.stderr)
    assert.deepEqual(learned.grants, [
      grant,
      [
        ...grant,
        ...edit,
        ...choices.flatMap((i) => ['--allow-tool', effectCandidates[i - 1].name]),
        '--confirm-trials',
        effectFlag,
      ],
    ])
    const notice = learned.stdout.split('输入 TRIAL')[0]
    assert.match(notice, /Size.*range 1 至 100/)
    assert.match(notice, /无外部影响.*反复执行/)
    assert.match(notice, /可重复性.*不推断业务含义/)
    assert.match(learned.stdout, /可用工具 desktop_read · desktop_effect_press_next/)
    assert.match(learned.stdout, /字符串参数 value.*同一字段/)
    assert.equal(learned.stdout.match(/live:\/\/session\/export\/txt/g)?.length, 1)
    assert.ok(learned.agent.includes('--confirm-edit') && !learned.agent.includes(effectFlag))
  }
})

test('connect desktop effects allow a subset of approved commands to publish', async (t) => {
  const candidates = [...textCandidates, effectCandidates[0]]
  const run = await desktopPreview(
    t,
    { menus: ['Edit'], candidates },
    {
      effectNames: ['desktop_effect_menu_upper', 'desktop_effect_menu_lower'],
    },
  )
  const flags = [effectFlag, '--menu', 'Edit']
  const choices = [3, 4, 1, 9, 2, 6]
  const learned = await run('OPEN\n' + choices.join(' ') + '\nTRIAL\n\n', flags)
  assert.equal(learned.status, 0, learned.stderr)
  assert.deepEqual(learned.grants, [
    ['--menu=Edit'],
    [
      '--menu=Edit',
      ...edit,
      ...choices.flatMap((i) => ['--allow-tool', candidates[i - 1].name]),
      '--confirm-trials',
      effectFlag,
    ],
  ])
  assert.match(learned.stdout, /已验证 2 项操作/)
  assert.ok(learned.published)
  const unapproved = await run('OPEN\n1 2\nTRIAL\n', [effectFlag])
  assert.notEqual(unapproved.status, 0)
  assert.deepEqual(unapproved.grants, [[]])
  assert.match(unapproved.stderr, /菜单项目与授权路径不符/)
})

test('connect desktop effects reject conflicting modes and invalid control sets before trials', async (t) => {
  const candidates = [
    ...effectCandidates,
    { name: 'desktop_busy', control: { kind: 'text', label: 'Busy', value: 'occupied' } },
    { name: 'desktop_mark', control: { kind: 'check', label: 'Marked' } },
    { name: 'desktop_missing', control: { kind: 'range', label: 'Missing', min: 0 } },
    { name: 'desktop_fraction', control: { kind: 'range', label: 'Fraction', min: 0.1, max: 1 } },
    ...textCandidates.slice(1),
    {
      name: 'desktop_badvalue',
      control: { kind: 'range', label: 'Fractional value', min: 1, max: 20, value: '2.25' },
    },
    { name: 'desktop_read', control: { kind: 'press', label: 'Unexpected' } },
  ]
  const run = await desktopPreview(t, { menus: ['Edit'], candidates })
  const flags = [effectFlag, '--menu', 'Edit']
  for (const [target, extra] of [
    ['index.html', []],
    ['Board.app', ['--menus']],
    ['Board.app', ['--learn-task', 'a.json']],
    ['Board.app', ['--discover-task', 'a.json']],
    ['Board.app', ['--discover-operations']],
    ['Board.app', ['--menu', 'Edit', '--learn-text']],
    ['Board.app', ['--menu', 'Edit', '--discover-text']],
  ]) {
    const rejected = await run('OPEN\n', [effectFlag, ...extra], target)
    assert.notEqual(rejected.status, 0)
    assert.deepEqual(rejected.grants, [])
    assert.doesNotMatch(rejected.stdout, /输入 OPEN/)
  }
  for (const selection of [
    '1',
    '2',
    '1 8',
    '1 2 2',
    '1 2 3',
    '1 4',
    '1 5',
    '1 6',
    '1 7',
    '1 15',
    '2 16',
    '2 1 8 9 10 11 12',
  ]) {
    const rejected = await run('OPEN\n' + selection + '\nTRIAL\n', flags)
    assert.notEqual(rejected.status, 0)
    assert.deepEqual(rejected.grants, [['--menu=Edit']])
    assert.doesNotMatch(rejected.stdout, /输入 TRIAL|occupied/)
  }
})

test('connect desktop effects withdraw changed or expanded services before offering a client', async (t) => {
  for (const change of [
    { windowApproval: 'e'.repeat(64) },
    { extra: 'desktop_press_next' },
    { effectNames: [] },
    { effectNames: ['desktop_press_next'] },
    { effectNames: ['desktop_effect_press_next', 'desktop_effect_other'] },
  ]) {
    const run = await desktopPreview(t, { candidates: effectCandidates }, change)
    const refused = await run('OPEN\n1 2\nTRIAL\n试算\n', [effectFlag])
    assert.notEqual(refused.status, 0)
    assert.match(refused.stderr, /已撤下/)
    assert.equal(refused.published, false)
    assert.deepEqual(refused.agent, [])
  }
})

const suggestionFlags = [
  '--suggest-effects',
  '将短文转为大写',
  '--endpoint',
  'http://127.0.0.1:18742',
  '--model',
  'local-operator',
]
const suggestionItems = (...items) => items.map(({ name, title }) => ({ name, title }))
const editSuggestion = {
  menu: 'Edit',
  controls: suggestionItems(textCandidates[0], textCandidates[2], textCandidates[1]),
}
const editPreview = { menus: ['Edit', 'View'], candidates: textCandidates }

test('connect desktop requires one complete local suggestion request before OPEN', async (t) => {
  const run = await desktopPreview(t)
  const flags = suggestionFlags
  for (const invalid of [
    flags.slice(0, 4),
    flags.slice(2),
    [...flags.slice(0, 2), ...flags.slice(4)],
    ...[1, 3, 5].map((i) => flags.with(i, '  ')),
    flags.with(3, 'https://example.org'),
    flags.with(3, 'http://127.0.0.1:1234/v1'),
    flags.with(3, 'http://127.0.0.1:65536'),
    ...[
      '--menu=Edit',
      '--menus',
      effectFlag,
      '--discover-operations',
      '--learn-text',
      '--discover-text',
      '--learn-task=a',
      '--discover-task=b',
      '--headless',
      '--asset=a.js',
      '--page=b.html',
    ].map((f) => [...flags, f]),
  ]) {
    const rejected = await run('OPEN\nTRIAL\n', invalid)
    assert.notEqual(rejected.status, 0)
    assert.deepEqual(rejected.grants, [])
    assert.doesNotMatch(rejected.stdout, /输入 OPEN/)
  }
  const web = await run('OPEN\nTRIAL\n', flags, 'index.html')
  assert.notEqual(web.status, 0)
  assert.deepEqual(web.grants, [])
  const declined = await run('\n', flags)
  assert.equal(declined.status, 0, declined.stderr)
  assert.deepEqual(declined.grants, [])
  const notice = declined.stdout.split('输入 OPEN')[0]
  assert.match(notice, /local-operator.*127\.0\.0\.1:18742.*将短文转为大写/)
  assert.match(notice, /可见菜单目录.*至多一个菜单/)
  assert.match(notice, /目标.*控件标签.*本机模型/)
})

test('connect desktop suggested effects stay read-only without a match or exact TRIAL', async (t) => {
  const none = await desktopPreview(t, editPreview, { proposal: null })
  const noMatch = await none('OPEN\n1 2\nTRIAL\n', suggestionFlags)
  assert.equal(noMatch.status, 0, noMatch.stderr)
  assert.deepEqual(noMatch.grants, [suggestionFlags])
  assert.match(noMatch.stdout, /保留只读服务[\s\S]*可用工具 desktop_read/)
  assert.doesNotMatch(noMatch.stdout, /输入 TRIAL|编号|--menu|UTF-8/)
  assert.deepEqual(noMatch.agent, [])
  const run = await desktopPreview(t, editPreview, { proposal: editSuggestion })
  for (const answer of ['', 'trial', 'AUTO', '1 2', 'TRIAL 1']) {
    const declined = await run('OPEN\n' + answer + '\nTRIAL\n', suggestionFlags)
    assert.equal(declined.status, 0, declined.stderr)
    assert.deepEqual(declined.grants, [suggestionFlags])
    assert.match(declined.stdout, /输入 TRIAL[\s\S]*可用工具 desktop_read/)
    assert.doesNotMatch(declined.stdout, /编号|UTF-8/)
    assert.deepEqual(declined.agent, [])
  }
})

test('connect desktop suggested effects use the same endpoint only for an explicit new task', async (t) => {
  const buttons = suggestionItems(effectCandidates[2], effectCandidates[0])
  for (const [target, grant, identity, proposal, action] of [
    ['Board.app', [], editPreview, editSuggestion, 'desktop_effect_menu_upper'],
    [
      '/usr/bin/Board',
      image,
      { candidates: effectCandidates },
      { menu: null, controls: buttons },
      'desktop_effect_press_next',
    ],
  ]) {
    const run = await desktopPreview(t, identity, { proposal, effectNames: [action] })
    const flags = [...grant, ...suggestionFlags.with(5, 'my-local-model')]
    const generated = await run('OPEN\nTRIAL\n\n', flags, target)
    assert.equal(generated.status, 0, generated.stderr)
    assert.ok(generated.published)
    assert.deepEqual(generated.agent, [])
    const notice = generated.stdout.split('输入任务让本机 AI')[0]
    assert.match(notice, /继续使用本机模型.*my-local-model.*127\.0\.0\.1:18742/)
    assert.match(notice, /新任务.*工具说明.*界面数据.*操作结果.*保存在本机/)
    const result = await run('OPEN\nTRIAL\n试用 Blue River\n', flags, target)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.grants, [
      flags,
      [
        ...grant,
        ...(proposal.menu ? ['--menu=' + proposal.menu] : []),
        ...edit,
        ...proposal.controls.flatMap(({ name }) => ['--allow-tool', name]),
        '--confirm-trials',
        effectFlag,
      ],
    ])
    const review = result.stdout.split('输入 TRIAL')[0]
    assert.doesNotMatch(review, /编号|Lowercase|Trim|键入 ID/)
    for (const { title, name } of proposal.controls)
      assert.ok(review.includes(JSON.stringify(title) + ' ' + JSON.stringify(name)))
    assert.match(review, /字段[\s\S]*目标命令[\s\S]*可重复性/)
    assert.ok(result.stdout.includes('可用工具 desktop_read · ' + action))
    assert.match(result.stdout, /字符串参数 value.*同一字段[\s\S]*live:\/\/session\/export\/txt/)
    assert.ok(result.published)
    assert.deepEqual(result.agent, [
      'live-agent',
      result.service,
      '--endpoint',
      'http://127.0.0.1:18742',
      '--model',
      'my-local-model',
      '--pin',
      approval,
      '--confirm-open',
      ...grant,
      '--confirm-edit',
      '--goal',
      '试用 Blue River',
      '--out',
      resolve(result.service, '../result'),
      '--trace',
    ])
    assert.match(result.stdout, /模型回答.*操作完成[\s\S]*实际回读.*BLUE RIVER/)
  }
  const run = await desktopPreview(t, editPreview, { proposal: editSuggestion, failAgent: true })
  const failed = await run('OPEN\nTRIAL\n试用\n', suggestionFlags)
  assert.notEqual(failed.status, 0)
  assert.equal(failed.agent[0], 'live-agent')
  assert.match(failed.stderr, /LIVE_AGENT_EXIT/)
  assert.ok(failed.published)
})

test('connect desktop refuses malformed effect suggestions and expanded services', async (t) => {
  const [field, select, action] = editSuggestion.controls
  const [button] = suggestionItems(effectCandidates[0])
  for (const [proposal, preview, identity] of [
    [undefined],
    [editSuggestion, { edit: true }],
    [editSuggestion, { actions: ['desktop_read', 'desktop_set_text'] }],
    [editSuggestion, {}, { approval: 'bad' }],
    [editSuggestion, {}, { menus: ['Edit', 'Edit'] }],
    [editSuggestion, {}, { candidates: [...textCandidates, textCandidates[0]] }],
    ...[
      [field, button],
      [field, select, button],
      [field, button, action],
    ].map((controls) => [
      { menu: 'Edit', controls },
      {},
      { candidates: [...textCandidates, effectCandidates[0]] },
    ]),
    [
      { menu: 'Edit', controls: [...suggestionItems(effectCandidates[2]), select, action] },
      {},
      { candidates: [...textCandidates, effectCandidates[2]] },
    ],
    [{ ...editSuggestion, menu: null }],
    [{ ...editSuggestion, menu: 'Other' }],
    [{ ...editSuggestion, menu: 'View' }],
    [{ ...editSuggestion, extra: 'ignored' }],
    ...[
      [field],
      [action, field],
      [field, field],
      [field, action, action],
      [field, select, action, ...suggestionItems(textCandidates[3])],
      [field, { ...action, name: 'desktop_unknown' }],
      [field, { ...action, title: 'injected title' }],
      [field, { ...action, extra: 'ignored' }],
    ].map((controls) => [{ ...editSuggestion, controls }]),
  ]) {
    const run = await desktopPreview(t, { ...editPreview, ...identity }, { proposal, preview })
    const invalid = await run('OPEN\nTRIAL\n', suggestionFlags)
    assert.notEqual(invalid.status, 0)
    assert.deepEqual(invalid.grants, [suggestionFlags])
    assert.doesNotMatch(invalid.stdout, /输入 TRIAL|injected title|编号/)
  }
  for (const drift of [{ windowApproval: 'e'.repeat(64) }, { extra: action.name }]) {
    const run = await desktopPreview(t, editPreview, { proposal: editSuggestion, ...drift })
    const invalid = await run('OPEN\nTRIAL\n试用\n', suggestionFlags)
    assert.notEqual(invalid.status, 0)
    assert.match(invalid.stderr, /已撤下/)
    assert.equal(invalid.published, false)
    assert.deepEqual(invalid.agent, [])
  }
})

const formFlags = ['--suggest-form', '从数量、说明和备注计算结果', ...suggestionFlags.slice(2)]
const formCandidates = [
  ...effectCandidates,
  textCandidates[0],
  {
    name: 'desktop_set_result',
    title: 'Total',
    control: { kind: 'text', label: 'Total', value: 'initial-only' },
  },
]
const [calculate, note, size, editor, total] = suggestionItems(...formCandidates)
const formProposal = { inputs: [size, note, editor], output: total, button: calculate }
function publishedForm({ inputs, output, button }) {
  const steps = inputs.map(({ name }, i) => ({
    kind: 'value',
    tool: name,
    input: ['amount', 'brief', 'details'][i],
  }))
  if (button) steps.push({ kind: 'fixed', tool: button.name })
  return {
    name: 'desktop_form_result',
    channel: output.name,
    plan: { steps, digits: {} },
    trials: Array(2 * (inputs.length + 2)).fill({}),
  }
}

const fields = '--discover-fields'
const fieldProposal = {
  approval: 'c'.repeat(64),
  inputs: [
    { ...size, samples: ['12', '45', '76'] },
    { ...note, samples: ['first', 'second', 'third'] },
    { ...editor, samples: ['blue\nriver', 'gold\nlake', 'red\nstream'] },
  ],
  outputs: [size, note, editor, total],
}
const fieldEvidence = {
  repeats: 2,
  trials: fieldProposal.inputs.flatMap(({ name, samples }) =>
    samples.map((input) => ({
      tool: name,
      input,
      before: '1'.repeat(64),
      after: '2'.repeat(64),
      changed: [total.name],
      echoes: [],
    })),
  ),
}
const fieldPlans = [[size, note], [editor]].map((inputs) => ({
  kind: 'form',
  name: 'desktop_form_result_from_' + inputs.map((i) => i.title.toLowerCase()).join('_'),
  tools: inputs.map((i) => i.name),
  result: total.name,
}))
const discovered = {
  fieldProposal,
  fieldEvidence,
  proposal: { approval: 'd'.repeat(64), menus: [], plans: fieldPlans },
  evidence: fieldPlans.map(({ name, tools }) => ({
    form: { ...publishedForm({ inputs: tools.map((name) => ({ name })), output: total }), name },
  })),
}
const exploreFields = [
  fields,
  '--approve-fields',
  fieldProposal.approval,
  '--confirm-edit',
  '--confirm-trials',
]
const fieldIdentity = { candidates: formCandidates }

test('connect desktop fields separates OPEN, PROBE, and TRIAL and binds only the probe report', async (t) => {
  const run = await desktopPreview(t, fieldIdentity, discovered)
  const flags = [...image, fields]
  const result = await run('OPEN\nPROBE\nTRIAL\n\n', flags, '/usr/bin/Board')
  assert.equal(result.status, 0, result.stderr)
  assert.ok(result.published)
  assert.deepEqual(result.agent, [])
  assert.deepEqual(result.grants, [
    flags,
    [...image, ...exploreFields],
    [
      ...image,
      '--apply-suggestions',
      resolve(result.service, '../probe/report.json'),
      '--approve-suggestions',
      discovered.proposal.approval,
      '--confirm-edit',
      '--confirm-trials',
    ],
  ])
  const [first, second] = result.stdout.split('输入 PROBE')
  assert.match(first, /无需模型.*\n[\s\S]*输入 OPEN/)
  for (const { title, samples } of fieldProposal.inputs)
    assert.ok(first.includes(JSON.stringify(title) + ' ' + JSON.stringify(samples)))
  assert.ok(first.includes(JSON.stringify(fieldProposal.outputs.map((o) => o.title))))
  assert.doesNotMatch(result.stdout, /initial-only|Next|选择编号/)
  assert.match(
    second,
    /候选表单 1[\s\S]*"Size"[\s\S]*"Note"[\s\S]*"Total"[\s\S]*候选表单 2[\s\S]*"Editor"[\s\S]*"Total"[\s\S]*输入 TRIAL[\s\S]*已验证 2 项/,
  )
})

test('connect desktop fields requires an exclusive mode and preserves only the latest read-only preview on refusal', async (t) => {
  const run = await desktopPreview(t, fieldIdentity, discovered)
  for (const extra of [
    ['--menu', 'Edit'],
    ['--menus'],
    ['--learn-task', 'lesson.json'],
    ['--discover-text'],
    ['--discover-effects'],
    ['--discover-operations'],
    suggestionFlags,
    formFlags,
    ['--suggest', 'find', ...suggestionFlags.slice(2)],
    suggestionFlags.slice(2),
  ]) {
    const bad = await run('OPEN\nPROBE\nTRIAL\n', [fields, ...extra])
    assert.notEqual(bad.status, 0)
    assert.deepEqual(bad.grants, [])
  }
  const noFields = await desktopPreview(t, fieldIdentity, { fieldProposal: null })
  const noPlans = await desktopPreview(t, fieldIdentity, { ...discovered, proposal: null })
  assert.deepEqual((await run('\n', [fields])).grants, [])
  for (const [request, input, probed] of [
    [noFields, 'OPEN\nPROBE\nTRIAL\n', false],
    [run, 'OPEN\nTRIAL\n', false],
    [run, 'OPEN\n\n', false],
    [run, 'OPEN\nPROBE\n\n', true],
    [noPlans, 'OPEN\nPROBE\nTRIAL\n', true],
  ]) {
    const result = await request(input, [fields])
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.grants, probed ? [[fields], exploreFields] : [[fields]])
    assert.match(result.stdout, probed ? /probe\/mcp.json/ : /view\/mcp.json/)
    assert.match(result.stdout, /可用工具 desktop_read\n/)
    assert.deepEqual(result.agent, [])
    assert.equal(result.published, false)
  }
})

test('connect desktop fields discloses unaddressable text groups before PROBE', async (t) => {
  const run = await desktopPreview(t, fieldIdentity, {
    ...discovered,
    fieldProposal: { ...fieldProposal, passive: [{ title: 'Text', count: 2 }] },
  })
  const result = await run('OPEN\nPROBE\nTRIAL\n\n', [fields])
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /允许同步变化的同名文本框 "Text" 2 个，仅观察[^\n]*[\s\S]*输入 PROBE/)
  assert.ok(result.published)
})

test('connect desktop fields rejects expanded fields and invalid sample values before PROBE', async (t) => {
  const [number, text] = fieldProposal.inputs
  for (const patch of [
    { approval: 'not-a-digest' },
    { inputs: [] },
    { inputs: [text, text] },
    { inputs: [{ ...text, title: 'Changed' }] },
    { inputs: [{ ...number, ...calculate }] },
    { inputs: [{ ...number, samples: ['12', '23', '101'] }] },
    { inputs: [{ ...text, samples: ['a', 2, 'b'] }] },
    { inputs: [{ ...text, samples: ['a', 'b'] }] },
    { outputs: [note, note] },
    { outputs: [calculate] },
    { outputs: [total] },
    { passive: [{ title: 'Text', count: 1 }] },
    { passive: [{ title: 'Text', count: 14 }] },
    { passive: [{ title: number.title, count: 2 }] },
    { passive: [{ title: 'Text', count: 2, name: 'desktop_set_text' }] },
    {
      passive: [
        { title: 'Text', count: 2 },
        { title: 'Text', count: 2 },
      ],
    },
  ]) {
    const run = await desktopPreview(t, fieldIdentity, {
      ...discovered,
      fieldProposal: { ...fieldProposal, ...patch },
    })
    const result = await run('OPEN\nPROBE\nTRIAL\n', [fields])
    assert.notEqual(result.status, 0)
    assert.deepEqual(result.grants, [[fields]])
    assert.doesNotMatch(result.stdout, /输入 PROBE/)
  }
})

test('connect desktop fields refuses window, scope, evidence or plan drift before TRIAL', async (t) => {
  const first = fieldPlans[0]
  const trial = fieldEvidence.trials[0]
  const plan = (patch) => ({
    suggestions: { ...discovered.proposal, plans: [{ ...first, ...patch }] },
  })
  for (const probe of [
    { edit: true },
    { actions: ['desktop_read', note.name] },
    { identity: { ...fieldIdentity, approval: '9'.repeat(64) } },
    { identity: { approval, candidates: formCandidates.slice(1) } },
    { fieldProposal: { ...fieldProposal, inputs: fieldProposal.inputs.toReversed() } },
    { fieldEvidence: null },
    { fieldEvidence: { ...fieldEvidence, repeats: 1 } },
    ...[{ input: 'unapproved' }, { changed: [calculate.name] }, { tool: total.name }].map(
      (change) => ({
        fieldEvidence: {
          ...fieldEvidence,
          trials: fieldEvidence.trials.with(0, { ...trial, ...change }),
        },
      }),
    ),
    plan({ tools: [note.name, calculate.name] }),
    plan({ result: calculate.name }),
    plan({ tools: [total.name], result: note.name }),
    plan({ result: size.name }),
    {
      suggestions: {
        ...discovered.proposal,
        plans: [
          { kind: 'effect', name: 'desktop_effect_press_next', tools: [note.name, calculate.name] },
        ],
      },
    },
    { suggestions: { ...discovered.proposal, menus: ['Edit'] } },
  ]) {
    const run = await desktopPreview(t, fieldIdentity, { ...discovered, probe })
    const result = await run('OPEN\nPROBE\nTRIAL\n', [fields])
    assert.notEqual(result.status, 0)
    assert.deepEqual(result.grants, [[fields], exploreFields])
    assert.doesNotMatch(result.stdout, /输入 TRIAL/)
  }
})

test('connect desktop fields withdraws the service on publication drift', async (t) => {
  const { form } = discovered.evidence[0]
  for (const change of [
    { extra: note.name },
    { windowApproval: '9'.repeat(64) },
    { published: { ...discovered.proposal, plans: fieldPlans.toReversed() } },
    ...[
      { channel: editor.name },
      { plan: { ...form.plan, steps: form.plan.steps.toReversed() } },
    ].map((patch) => ({
      evidence: discovered.evidence.with(0, { form: { ...form, ...patch } }),
    })),
  ]) {
    const run = await desktopPreview(t, fieldIdentity, { ...discovered, ...change })
    const result = await run('OPEN\nPROBE\nTRIAL\n运行\n', [fields])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /撤下/)
    assert.equal(result.published, false)
    assert.deepEqual(result.agent, [])
  }
})

test('connect desktop form suggestions need an exclusive goal and approval before trials', async (t) => {
  const identity = { candidates: formCandidates }
  const run = await desktopPreview(t, identity, { proposal: formProposal })
  for (const invalid of [
    formFlags.slice(0, 4),
    formFlags.with(1, ''),
    ...[
      '--suggest-effects=other',
      '--menu=Edit',
      '--menus',
      '--discover-effects',
      '--discover-text',
      '--learn-task=a',
      '--headless',
    ].map((flag) => [...formFlags, flag]),
  ]) {
    const rejected = await run('OPEN\nTRIAL\n', invalid)
    assert.notEqual(rejected.status, 0)
    assert.deepEqual(rejected.grants, [])
  }
  const cancelled = await run('\n', formFlags)
  assert.deepEqual(cancelled.grants, [])
  const notice = cancelled.stdout.split('输入 OPEN')[0]
  assert.match(notice, /目标.*控件标签.*数值范围.*本机模型.*不读取菜单/)
  assert.doesNotMatch(notice, /可见菜单目录/)
  const none = await desktopPreview(t, identity, { proposal: null })
  for (const [launch, answer] of [
    [none, 'TRIAL'],
    [run, ''],
    [run, '1 2'],
    [run, 'trial'],
  ]) {
    const declined = await launch('OPEN\n' + answer + '\nTRIAL\n', formFlags)
    assert.equal(declined.status, 0, declined.stderr)
    assert.deepEqual(declined.grants, [formFlags])
    assert.match(declined.stdout, /可用工具 desktop_read/)
    assert.doesNotMatch(declined.stdout, /输入任务|控件编号|initial-only/)
    assert.deepEqual(declined.agent, [])
  }
})

test('connect desktop grants ordered form writes, an optional final button and a read-only output', async (t) => {
  for (const [proposal, grant, target, output] of [
    [formProposal, image, '/usr/bin/Board'],
    [{ inputs: [size, note], output: total }, [], 'Board.app', { kind: 'multiline' }],
    [{ inputs: [size], output: total }, [], 'Board.app', { kind: 'range', min: 0.1, max: 4.2 }],
  ]) {
    const candidates = output
      ? formCandidates.with(-1, { ...total, control: { label: 'Total', ...output } })
      : formCandidates
    const run = await desktopPreview(
      t,
      { candidates },
      { proposal, published: publishedForm(proposal) },
    )
    const result = await run(
      'OPEN\nTRIAL\n' + (proposal.button ? '试算' : '') + '\n',
      [...grant, ...formFlags],
      target,
    )
    assert.equal(result.status, 0, result.stderr)
    const writes = [...proposal.inputs, ...(proposal.button ? [proposal.button] : [])]
    assert.deepEqual(result.grants, [
      [...grant, ...formFlags],
      [
        ...grant,
        ...edit,
        ...writes.flatMap(({ name }) => ['--allow-tool', name]),
        '--confirm-trials',
        '--discover-form',
        total.name,
      ],
    ])
    const review = result.stdout.split('输入 TRIAL')[0]
    assert.match(review, /写入字段 1.*"Size".*range 1 至 100/)
    assert.match(review, /只读结果字段.*"Total".*"desktop_set_result"/)
    assert.doesNotMatch(review, /initial-only|控件编号/)
    assert.match(result.stdout, /可用工具 desktop_read · desktop_form_result/)
    assert.match(result.stdout, /"amount" → "Size"/)
    assert.match(result.stdout, /结果来自 "Total"[\s\S]*live:\/\/session\/export\/txt/)
    assert.ok(result.published)
    if (proposal.button) {
      assert.match(review, /写入字段 2.*"Note"[\s\S]*写入字段 3.*"Editor"[\s\S]*最后按下.*"Next"/)
      assert.match(result.stdout, /"brief" → "Note"[\s\S]*"details" → "Editor"/)
      assert.deepEqual(result.agent, [
        'live-agent',
        result.service,
        ...formFlags.slice(2),
        '--pin',
        approval,
        '--confirm-open',
        ...grant,
        '--confirm-edit',
        '--goal',
        '试算',
        '--out',
        resolve(result.service, '../result'),
        '--trace',
      ])
    } else {
      assert.doesNotMatch(review, /最后按下|Next/)
      assert.deepEqual(result.agent, [])
    }
  }
})

test('connect desktop rejects incomplete or inconsistent form suggestions before TRIAL', async (t) => {
  for (const change of [
    { inputs: [] },
    { inputs: [note, size, editor, total] },
    { inputs: [note, note] },
    { inputs: [calculate] },
    { inputs: [total], output: note },
    { inputs: [{ ...size, title: 'injected' }] },
    { output: editor },
    { output: calculate },
    { output: { ...total, name: 'desktop_set_unknown' } },
    { output: { ...total, title: 'injected' } },
    { button: size },
    { button: null },
    { button: { ...calculate, other: true } },
    { menu: 'Edit' },
  ]) {
    const run = await desktopPreview(
      t,
      { candidates: formCandidates },
      { proposal: { ...formProposal, ...change } },
    )
    const result = await run('OPEN\nTRIAL\n', formFlags)
    assert.notEqual(result.status, 0)
    assert.deepEqual(result.grants, [formFlags])
    assert.doesNotMatch(result.stdout, /输入 TRIAL|injected|initial-only/)
  }
})

test('connect desktop withdraws form services with changed channels, steps, or permissions', async (t) => {
  const published = publishedForm(formProposal)
  const [a, b, c, submit] = published.plan.steps
  for (const change of [
    { extra: total.name },
    { windowApproval: 'b'.repeat(64) },
    { published: { ...published, channel: note.name } },
    { published: { ...published, name: calculate.name } },
    { published: { ...published, trials: [] } },
    { published: { ...published, plan: { ...published.plan, digits: { x: 1 } } } },
    ...[
      [b, a, c, submit],
      [a, b, c],
      [a, submit, b, c],
      [a, b, { ...c, tool: total.name }, submit],
      [a, b, { ...c, input: a.input }, submit],
      [a, b, { ...c, input: 'constructor' }, submit],
      [a, b, c, { ...submit, tool: editor.name }],
    ].map((steps) => ({ published: { ...published, plan: { steps, digits: {} } } })),
  ]) {
    const run = await desktopPreview(
      t,
      { candidates: formCandidates },
      { proposal: formProposal, published, ...change },
    )
    const result = await run('OPEN\nTRIAL\n试算\n', formFlags)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /已撤下/)
    assert.equal(result.published, false)
    assert.deepEqual(result.agent, [])
  }
})

const taskModes = ['--learn-task', '--discover-task']
for (const mode of taskModes) {
  test('connect desktop grants ' + mode + ' only after TRIAL, even without a menu', async (t) => {
    const run = await desktopPreview(t)
    const task = [mode, '报价 示范.json']
    const preview = mode === '--discover-task' ? task : []
    const other = taskModes.find((flag) => flag !== mode)
    for (const [target, flags] of [
      ['index.html', task],
      ['Board.app', [mode + '=']],
      ['Board.app', [...task, other, 'other.json']],
      ['Board.app', [...task, '--menu', 'Review', '--learn-text']],
      ['Board.app', [...task, '--menu', 'Review', '--discover-text']],
    ]) {
      const invalid = await run('OPEN\n1\nTRIAL\n', flags, target)
      assert.notEqual(invalid.status, 0)
      assert.deepEqual(invalid.grants, [])
      assert.doesNotMatch(invalid.stdout, /输入 OPEN/)
    }
    for (const answer of ['', 'TEST', 'trial']) {
      const denied = await run('OPEN\n1\n' + answer + '\n', task)
      assert.equal(denied.status, 0, denied.stderr)
      assert.deepEqual(denied.grants, [preview])
      assert.match(denied.stdout, /输入 TRIAL/)
      assert.doesNotMatch(denied.stdout, /desktop_task_quote|live:\/\/session/)
    }
    const learned = await run('OPEN\n2\nTRIAL\n试算\n', task)
    assert.equal(learned.status, 0, learned.stderr)
    assert.deepEqual(learned.grants, [
      preview,
      [...edit, '--allow-tool', 'desktop_press_south', '--confirm-trials', ...task],
    ])
    const notice = learned.stdout.split('输入 TRIAL')[0]
    assert.match(notice, /报价 示范.json/)
    assert.match(notice, /合成数据.*明文保存/)
    if (mode === '--discover-task') {
      assert.match(learned.stdout, /从 2 种实测方案中选出 "South › Reset"/)
      assert.match(learned.stdout, /结果一致仍可能有误/)
      assert.match(notice, /只有输入和期望结果/)
      assert.match(notice, /反复重组所有选中控件.*任意输入参数.*任意选中字段/)
      assert.match(notice, /每个控件.*反复试验.*没有外部副作用/)
      assert.match(notice, /留出样本仅在搜索结束后用于验证/)
      assert.doesNotMatch(notice, /按示范中的步骤|执行两轮/)
    } else assert.match(notice, /留出验证.*两轮.*新的应用进程/)
    assert.match(learned.stdout, /可用工具 desktop_read · desktop_task_quote/)
    assert.match(learned.stdout, /live:\/\/session\/export\/txt/)
    assert.ok(learned.agent.includes('--confirm-edit'))
    assert.ok(task.every((arg) => !learned.agent.includes(arg)))
  })
}

test('connect desktop restricts task trials to 16 distinct supported controls', async (t) => {
  const candidates = [
    ...textCandidates,
    ...['text', 'range', ...Array(7).fill('press'), 'check', 'radio'].map((kind, i) => ({
      name: 'desktop_control_' + i,
      title: 'Item ' + i,
      control: { kind, label: 'Item ' + i },
    })),
  ]
  const run = await desktopPreview(t, { candidates, menus: ['Edit'] })
  const preview = [...image, '--menu=Edit']
  const target = '/usr/bin/Board'
  const order = Array.from({ length: 16 }, (_, i) => 16 - i)
  for (const mode of taskModes) {
    const task = [mode, 'task.json']
    const flags = [...preview, ...task]
    const initial = mode === '--discover-task' ? flags : preview
    for (const selection of ['1 1', '18', '19', [...order, 17].join(' ')]) {
      const invalid = await run('OPEN\n' + selection + '\nTRIAL\n', flags, target)
      assert.notEqual(invalid.status, 0)
      assert.deepEqual(invalid.grants, [initial])
      assert.doesNotMatch(invalid.stdout, /输入 TRIAL/)
    }
    const ok = await run('OPEN\n' + order.join(' ') + '\nTRIAL\n\n', flags, target)
    assert.equal(ok.status, 0, ok.stderr)
    assert.deepEqual(ok.grants, [
      initial,
      [
        ...preview,
        ...edit,
        ...order.flatMap((n) => ['--allow-tool', candidates[n - 1].name]),
        '--confirm-trials',
        ...task,
      ],
    ])
  }
})

const discover = ['--discover-task', '输入 输出.json']
const north = { name: 'desktop_press_north', title: 'North › Reset', reason: 'training-digit' }
const south = { name: 'desktop_press_south', title: 'South › Reset', reason: '确认键' }
const suggestion = { approval: 'b'.repeat(64), controls: [north, south], finish: south.name }

test('connect desktop previews the lesson locally and requires AUTO followed by TRIAL', async (t) => {
  const run = await desktopPreview(t, {}, { proposal: suggestion })
  const flags = [...image, ...discover]
  const target = '/usr/bin/Board'
  const abort = await run('\n', flags, target)
  assert.deepEqual(abort.grants, [])
  const beforeOpen = abort.stdout.split('输入 OPEN')[0]
  assert.match(beforeOpen, /本机读取示范文件.*输入 输出.json/)
  assert.match(beforeOpen, /不会将示范发送给应用.*不会写入只读服务/)
  for (const input of ['OPEN\n\n\n', 'OPEN\nAUTO\n\n', 'OPEN\nAUTO\nTEST\n']) {
    const stopped = await run(input, flags, target)
    assert.equal(stopped.status, 0, stopped.stderr)
    assert.deepEqual(stopped.grants, [flags])
    assert.doesNotMatch(stopped.stdout, /desktop_task_quote|live:\/\/session/)
  }
  const result = await run('OPEN\nAUTO\nTRIAL\n试算\n', flags, target)
  assert.equal(result.status, 0, result.stderr)
  const notice = result.stdout.split('输入 TRIAL')[0]
  assert.match(notice, /输入 AUTO/)
  assert.match(notice, /North › Reset.*desktop_press_north.*训练输入中用到的数字/)
  assert.match(notice, /South › Reset.*desktop_press_south.*确认键/)
  assert.match(notice, /仅可用于最后一步.*South › Reset/)
  assert.match(notice, /反复重组.*任意输入参数.*任意选中字段/)
  assert.deepEqual(result.grants, [
    flags,
    [
      ...image,
      '--confirm-edit',
      '--approve-task',
      suggestion.approval,
      '--confirm-trials',
      ...discover,
    ],
  ])
  assert.ok(result.published)
  assert.ok(!result.agent.includes('--approve-task') && !result.agent.includes('--discover-task'))

  const manual = await run('OPEN\n1\nTRIAL\n\n', discover)
  assert.equal(manual.status, 0, manual.stderr)
  assert.deepEqual(manual.grants, [
    discover,
    [...edit, '--allow-tool', north.name, '--confirm-trials', ...discover],
  ])
  assert.doesNotMatch(manual.stdout, /仅可用于最后一步/)
})

test('connect desktop allows manual discovery without suggestions and escapes proposal text', async (t) => {
  const none = await desktopPreview(t, {}, { proposal: null })
  const invalid = await none('OPEN\nAUTO\nTRIAL\n', discover)
  assert.notEqual(invalid.status, 0)
  assert.deepEqual(invalid.grants, [discover])
  assert.doesNotMatch(invalid.stdout, /输入 AUTO|输入 TRIAL/)
  const manual = await none('OPEN\n1\nTRIAL\n\n', discover)
  assert.equal(manual.status, 0, manual.stderr)
  assert.ok(manual.grants[1].includes('--approve-visible'))
  const proposal = {
    approval: suggestion.approval,
    controls: [{ ...north, reason: '提示\n\u001b[31m\u202e\u2028' }],
  }
  const run = await desktopPreview(t, {}, { proposal })
  const result = await run('OPEN\nAUTO\nTRIAL\n\n', discover)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /本建议没有限定末键/)
  assert.match(result.stdout, /提示\\n\\u001b/)
  assert.doesNotMatch(result.stdout, /[\u001b\u202e\u2028]/)
})

test('connect desktop rejects invalid proposals before displaying reasons or granting trials', async (t) => {
  const controls = Array.from({ length: 17 }, (_, i) => ({
    name: 'desktop_press_item_' + i,
    title: 'Key ' + i,
    reason: '数字键',
  }))
  const candidates = controls.map((c) => ({ ...c, control: { kind: 'press', label: c.title } }))
  for (const [change, override = {}] of [
    [{ approval: 'A'.repeat(64) }],
    [{ approval }],
    [{ controls: [] }],
    [{ controls }, { candidates }],
    [{ controls: [north, north] }],
    [{ controls: [{ ...north, title: south.title }, south] }],
    [{ controls: [{ ...north, name: 'desktop_press_missing' }, south] }],
    [{ controls: [{ ...north, reason: '' }, south] }],
    [{ finish: 'desktop_press_missing' }],
    [{ controls: [north] }],
    [
      { controls: [south] },
      { candidates: [{ ...south, control: { kind: 'text', label: 'Reset', groups: ['South'] } }] },
    ],
    [
      { controls: [south] },
      { candidates: [{ ...south, control: { kind: 'press', label: 'Reset', groups: ['North'] } }] },
    ],
    [
      { controls: [south] },
      {
        candidates: [{ ...south, control: { kind: 'press', label: ['Reset'], groups: ['South'] } }],
      },
    ],
  ]) {
    const run = await desktopPreview(t, override, { proposal: { ...suggestion, ...change } })
    const invalid = await run('OPEN\nAUTO\nTRIAL\n', discover)
    assert.notEqual(invalid.status, 0)
    assert.deepEqual(invalid.grants, [discover])
    assert.doesNotMatch(invalid.stdout, /输入 TRIAL|数字键|确认键/)
  }
})

test('connect desktop removes AUTO services when either approval changes', async (t) => {
  for (const mismatch of [
    { windowApproval: 'c'.repeat(64) },
    { published: null },
    { published: { approval: 'd'.repeat(64) } },
  ]) {
    const run = await desktopPreview(t, {}, { proposal: suggestion, ...mismatch })
    const drift = await run('OPEN\nAUTO\nTRIAL\n试算\n', discover)
    assert.notEqual(drift.status, 0)
    assert.equal(drift.grants.length, 2)
    assert.equal(drift.published, false)
    assert.match(drift.stderr, /已撤下/)
    assert.deepEqual(drift.agent, [])
  }
})

const discoverOps = '--discover-operations'
const keys = [...'0123456789', 'plus', 'minus', 'equals'].map((label) => ({
  name: 'desktop_press_' + label,
  title: label,
  control: { kind: 'press', label },
}))
function operationProposal(kind, candidates, reason) {
  return {
    kind,
    approval: 'd'.repeat(64),
    controls: candidates.map(({ name, title }) => ({ name, title, reason })),
  }
}
const keypad = {
  ...operationProposal('keypad', keys, '输入试算数字'),
  finish: keys.at(-1).name,
}

const batchFlags = (...goals) => [
  ...goals.flatMap((goal) => ['--suggest', goal]),
  ...suggestionFlags.slice(2),
]
const batchView = { ...editPreview, candidates: [...formCandidates, ...textCandidates.slice(1)] }
const upper = {
  kind: 'effect',
  name: 'desktop_effect_menu_upper',
  tools: editSuggestion.controls.map((c) => c.name),
}
const quote = {
  kind: 'form',
  name: 'desktop_form_result_from_size_note_next',
  tools: [size.name, note.name, calculate.name],
  result: total.name,
}
const add = {
  kind: 'keypad',
  name: 'desktop_add',
  tools: keys.filter((c) => c.title !== 'minus').map((c) => c.name),
}
const batchPlans = { approval: 'd'.repeat(64), menus: ['Edit'], plans: [quote, upper] }
const proofs = ({ plans }) =>
  plans.map(({ kind, name }) =>
    kind === 'form'
      ? { form: { name } }
      : kind === 'effect'
        ? { effects: { operations: [{ name }] } }
        : { operations: [{ name }] },
  )

test('connect desktop reviews spoken digit titles and rejects conflicting aliases before trials', async (t) => {
  const candidates = 'Zero One Two Three Four Five Six Seven Eight Nine Add Subtract Equals'
    .split(' ')
    .map((label) => ({
      name: 'desktop_press_' + label.toLowerCase(),
      title: label,
      control: { kind: 'press', label, role: 'BUTTON' },
    }))
  const plan = {
    ...add,
    tools: candidates.filter((c) => c.title !== 'Subtract').map((c) => c.name),
  }
  for (const [flags, proposal] of [
    [batchFlags('整数加法'), { ...batchPlans, menus: [], plans: [plan] }],
    [
      [discoverOps],
      { ...operationProposal('keypad', candidates, '合成试算'), finish: candidates.at(-1).name },
    ],
  ]) {
    const options = { proposal, evidence: proposal.plans && proofs(proposal) }
    const run = await desktopPreview(t, { candidates }, options)
    const valid = await run('OPEN\nTRIAL\n\n', flags)
    assert.equal(valid.status, 0, valid.stderr)
    assert.ok(valid.published)
    assert.match(valid.stdout.split('输入 TRIAL')[0], /"Zero"[\s\S]*"One"[\s\S]*"Equals"/)
    const mixed = structuredClone(candidates)
    mixed[1].control.role = 'TOGGLE_BUTTON'
    const alias = { ...keys[1], control: { ...keys[1].control, role: 'BUTTON' } }
    for (const controls of [mixed, [...candidates, alias]]) {
      const refused = await desktopPreview(t, { candidates: controls }, options)
      const invalid = await refused('OPEN\nTRIAL\n\n', flags)
      assert.notEqual(invalid.status, 0)
      assert.deepEqual(invalid.grants, [flags])
      assert.doesNotMatch(invalid.stdout, /输入 TRIAL/)
    }
  }
})

test('connect desktop batch reviews every ordered plan and applies the report once without sending goals again', async (t) => {
  const proposal = {
    ...batchPlans,
    plans: [
      quote,
      upper,
      {
        kind: 'effect',
        name: 'desktop_effect_menu_lower',
        tools: [editor.name, textCandidates[3].name],
      },
      { kind: 'effect', name: 'desktop_effect_press_next', tools: [size.name, calculate.name] },
    ],
  }
  const run = await desktopPreview(t, batchView, { proposal, evidence: proofs(proposal) })
  const flags = [...image, ...batchFlags('报价', '转大写', '转小写', '加大尺寸')]
  const result = await run('OPEN\nTRIAL\n将 blue river 转大写\n', flags, '/usr/bin/Board')
  assert.equal(result.status, 0, result.stderr)
  assert.ok(result.published)
  assert.deepEqual(result.grants, [
    flags,
    [
      ...image,
      '--apply-suggestions',
      resolve(result.service, '../view/report.json'),
      '--approve-suggestions',
      proposal.approval,
      '--confirm-edit',
      '--confirm-trials',
    ],
  ])
  assert.equal(result.stdout.match(/输入 TRIAL/g)?.length, 1)
  const review = result.stdout.split('输入 TRIAL')[0]
  assert.match(review, /每项目标至多查看一个菜单.*\n[\s\S]*输入 OPEN/)
  assert.match(
    review,
    /目标 1 "报价"[\s\S]*"Size"[\s\S]*"Note"[\s\S]*"Next"[\s\S]*只读结果字段 "Total"/,
  )
  assert.match(
    review,
    /目标 2 "转大写"[\s\S]*"Editor"[\s\S]*Edit › Select All[\s\S]*Edit › Uppercase[\s\S]*同一字段 "Editor"[\s\S]*目标 3 "转小写"[\s\S]*目标 4 "加大尺寸"/,
  )
  assert.doesNotMatch(review, /initial-only|Indent|选择编号/)
  assert.deepEqual(result.agent.slice(0, 6), ['live-agent', result.service, ...flags.slice(-4)])
  assert.equal(result.agent[result.agent.indexOf('--goal') + 1], '将 blue river 转大写')
})

test('connect desktop batch allows shared keypad buttons and leaves absent or declined suggestions read-only', async (t) => {
  const proposal = {
    ...batchPlans,
    menus: [],
    plans: [add, { ...add, name: 'desktop_subtract', tools: add.tools.with(10, keys[11].name) }],
  }
  const flags = batchFlags('整数加法', '整数减法')
  const run = await desktopPreview(
    t,
    { candidates: keys },
    { proposal, evidence: proofs(proposal) },
  )
  const ok = await run('OPEN\nTRIAL\n\n', flags)
  assert.equal(ok.status, 0, ok.stderr)
  assert.ok(ok.published)
  assert.match(
    ok.stdout,
    /plus.*equals[\s\S]*minus.*equals[\s\S]*desktop_read · desktop_add · desktop_subtract/,
  )
  assert.deepEqual(ok.agent, [])
  const single = { ...proposal, plans: [quote] }
  const form = await desktopPreview(
    t,
    { candidates: formCandidates },
    { proposal: single, evidence: proofs(single) },
  )
  const alone = await form('OPEN\nTRIAL\n\n', batchFlags('报价'))
  assert.equal(alone.status, 0, alone.stderr)
  assert.ok(alone.published)
  const none = await desktopPreview(t, { candidates: keys }, { proposal: null })
  for (const result of [
    await none('OPEN\nTRIAL\n任务\n', flags),
    await run('OPEN\nTEST\n任务\n', flags),
  ]) {
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.grants, [flags])
    assert.deepEqual(result.agent, [])
    assert.doesNotMatch(result.stdout, /编号|输入任务/)
  }
})

test('connect desktop batch rejects incomplete or conflicting requests before opening', async (t) => {
  const run = await desktopPreview(t)
  const one = batchFlags('目标')
  for (const flags of [
    one.slice(0, 2),
    batchFlags('  '),
    batchFlags('1', '2', '3', '4', '5'),
    batchFlags('算 A', '算  ａ'),
    ...[
      ['--suggest-form', '目标'],
      ['--suggest-effects', '目标'],
      ['--menus'],
      ['--menu', 'Edit'],
      ['--learn-task', 'case.json'],
      ['--discover-effects'],
      ['--discover-operations'],
    ].map((other) => [...one, ...other]),
  ]) {
    const invalid = await run('OPEN\nTRIAL\n', flags)
    assert.notEqual(invalid.status, 0)
    assert.deepEqual(invalid.grants, [])
    assert.doesNotMatch(invalid.stdout, /输入 OPEN/)
  }
})

test('connect desktop batch refuses malformed scopes, channels and key sequences before TRIAL', async (t) => {
  const other = {
    name: 'desktop_menu_zoom',
    title: 'View › Zoom',
    control: { kind: 'menu', groups: ['View'], label: 'Zoom' },
  }
  const zoom = {
    kind: 'effect',
    name: 'desktop_effect_menu_zoom',
    tools: [editor.name, other.name],
  }
  const both = { ...batchView, candidates: [...batchView.candidates, other] }
  for (const [view, change, count = 2] of [
    [batchView, { approval: 'X'.repeat(64) }],
    [batchView, { plans: [quote] }],
    [batchView, { plans: [upper, upper] }],
    [batchView, { plans: [{ ...quote, result: size.name }, upper] }],
    [batchView, { plans: [{ ...quote, tools: [calculate.name, size.name] }, upper] }],
    [batchView, { plans: [quote, { ...upper, tools: [editor.name, 'desktop_menu_missing'] }] }],
    [batchView, { plans: [quote, { ...upper, result: total.name }] }],
    [
      batchView,
      { plans: [quote, { ...upper, tools: [editor.name, calculate.name, upper.tools[2]] }] },
    ],
    [both, { menus: ['View', 'Edit'], plans: [upper, zoom] }],
    [
      both,
      {
        menus: ['Edit', 'View'],
        plans: [upper, { ...zoom, tools: [editor.name, upper.tools[1], other.name] }],
      },
    ],
    ...[add.tools.with(10, keys[11].name), add.tools.toReversed(), add.tools.slice(1)].map(
      (tools) => [{ candidates: keys }, { menus: [], plans: [{ ...add, tools }] }, 1],
    ),
  ]) {
    const run = await desktopPreview(t, view, { proposal: { ...batchPlans, ...change } })
    const flags = batchFlags(...['一', '二'].slice(0, count))
    const invalid = await run('OPEN\nTRIAL\n任务\n', flags)
    assert.notEqual(invalid.status, 0)
    assert.deepEqual(invalid.grants, [flags])
    assert.doesNotMatch(invalid.stdout, /输入 TRIAL/)
  }
})

test('connect desktop batch withdraws the whole service on report, proof, permission or action drift', async (t) => {
  const evidence = proofs(batchPlans)
  for (const change of [
    { published: { ...batchPlans, approval: 'c'.repeat(64) } },
    { published: { ...batchPlans, plans: [upper, quote] } },
    { windowApproval: 'f'.repeat(64) },
    { extra: 'desktop_press_next' },
    { evidence: [] },
    { evidence: evidence.toReversed() },
    {
      evidence: [
        evidence[0],
        { effects: { operations: [{ name: upper.name }, { name: upper.name }] } },
      ],
    },
  ]) {
    const run = await desktopPreview(t, batchView, { proposal: batchPlans, evidence, ...change })
    const drift = await run('OPEN\nTRIAL\n任务\n', batchFlags('报价', '转大写'))
    assert.notEqual(drift.status, 0)
    assert.match(drift.stderr, /撤下/)
    assert.equal(drift.published, false)
    assert.deepEqual(drift.agent, [])
  }
})

const autoScope = [
  discoverOps,
  '--approve-operations',
  keypad.approval,
  '--confirm-edit',
  '--confirm-trials',
]

const channels = ['red', 'green', 'blue'].map((label) => ({
  name: 'desktop_set_' + label,
  title: label,
  control: { kind: 'range', label, min: 0, max: 255 },
}))
const automatic = ['--auto']
const autoPad = { discovery: { mode: 'operations', menus: [] }, operationProposal: keypad }
const autoFields = { discovery: { mode: 'fields', menus: [] }, fieldProposal }
const rootMenu = '编辑 选项'
const localized = {
  menus: ['文件', rootMenu],
  candidates: [
    textCandidates[0],
    ...textCandidates.slice(1, 4).map(({ name, control }) => ({
      name,
      title: rootMenu + ' › ' + control.label,
      control: { ...control, groups: [rootMenu] },
    })),
  ],
}
const autoEditor = {
  discovery: { mode: 'operations', menus: [rootMenu] },
  operationProposal: operationProposal('editor', localized.candidates, '试验文本变换'),
}

test('connect desktop --auto accepts only an exclusive desktop preview and never upgrades a read route', async (t) => {
  const run = await desktopPreview(t, {}, { preview: { discovery: { mode: 'read', menus: [] } } })
  for (const flags of [
    ['--window'],
    ['--menu', 'Edit'],
    ['--menus'],
    [discoverOps],
    [fields],
    [effectFlag],
    ['--learn-text'],
    ['--discover-text'],
    ...taskModes.map((mode) => [mode, 'task.json']),
    ['--model', 'local'],
    suggestionFlags,
    formFlags,
    batchFlags('目标'),
    [],
  ]) {
    const refused = await run(
      'OPEN\nTRIAL\n',
      [...automatic, ...flags],
      flags.length ? 'Board.app' : 'index.html',
    )
    assert.notEqual(refused.status, 0)
    assert.deepEqual(refused.grants, [])
    assert.doesNotMatch(refused.stdout, /输入 OPEN/)
  }
  const cancelled = await run('\n', automatic)
  assert.deepEqual(cancelled.grants, [])
  assert.match(cancelled.stdout, /只读预览.*一个编辑菜单.*另行确认[\s\S]*输入 OPEN/)
  const branch = await desktopPreview(t, localized, {
    preview: { discovery: { mode: 'read', menus: [rootMenu] } },
  })
  for (const command of [run, branch]) {
    const result = await command('OPEN\n1\nPROBE\nTRIAL\n任务\n', automatic)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.grants, [automatic])
    assert.match(result.stdout, /只读服务.*--window[\s\S]*可用工具 desktop_read/)
    assert.doesNotMatch(result.stdout, /输入 PROBE|输入 TRIAL|控件编号|输入任务/)
    if (command === branch) assert.ok(result.stdout.includes(rootMenu))
    assert.deepEqual(result.agent, [])
  }
})

test('connect desktop --auto reviews operations and reuses exactly one localized branch only after TRIAL', async (t) => {
  for (const [identity, preview, menus] of [
    [{ candidates: keys }, autoPad, []],
    [localized, autoEditor, ['--menu=' + rootMenu]],
    [
      { candidates: channels },
      { ...autoPad, operationProposal: operationProposal('rgb', channels, '试算颜色') },
      [],
    ],
  ]) {
    const run = await desktopPreview(t, identity, { preview, proposal: preview.operationProposal })
    const denied = await run('OPEN\nPROBE\nTRIAL\n', automatic)
    assert.deepEqual(denied.grants, [automatic])
    assert.deepEqual(denied.agent, [])
    const result = await run('OPEN\nTRIAL\n任务\n', [...image, ...automatic], '/usr/bin/Board')
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.grants, [
      [...image, ...automatic],
      [...image, ...menus, ...autoScope],
    ])
    assert.match(result.stdout, /输入 TRIAL[\s\S]*已验证 [12] 项/)
    if (identity.candidates === channels) assert.match(result.stdout, /desktop_rgb_to_hex/)
    if (menus.length) assert.ok(result.stdout.split('输入 TRIAL')[0].includes(rootMenu))
    assert.ok(!result.agent.includes('--auto') && result.agent.includes('--confirm-edit'))
  }
})

test('connect desktop --auto requires PROBE before field discovery and a separate approval tied to that report', async (t) => {
  const run = await desktopPreview(t, fieldIdentity, { ...discovered, preview: autoFields })
  const denied = await run('OPEN\nTRIAL\n', automatic)
  assert.deepEqual(denied.grants, [automatic])
  const read = await run('OPEN\nPROBE\n\n', automatic)
  assert.deepEqual(read.grants, [automatic, exploreFields])
  assert.equal(read.published, false)
  const result = await run('OPEN\nPROBE\nTRIAL\n\n', automatic)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.grants, [
    automatic,
    exploreFields,
    [
      '--apply-suggestions',
      resolve(result.service, '../probe/report.json'),
      '--approve-suggestions',
      discovered.proposal.approval,
      '--confirm-edit',
      '--confirm-trials',
    ],
  ])
  assert.match(result.stdout, /输入 PROBE[\s\S]*候选表单[\s\S]*输入 TRIAL[\s\S]*表单工具/)
})

const initial = '1'.repeat(64)
const documentView = { ...localized, initial, approval }
const { name: documentName, title: documentTitle } = localized.candidates[0]
const sample = 'A2m Sample'
const autoDocument = {
  discovery: { mode: 'document', menus: [rootMenu] },
  documentProposal: { name: documentName, title: documentTitle, sample },
}
const documentTrial = {
  name: documentName,
  sample,
  changed: true,
  before: initial,
  after: '2'.repeat(64),
  revealed: [],
}
const documentService = {
  actions: ['desktop_read', documentName],
  identity: { ...documentView, trials: [documentTrial] },
}

test('connect desktop --auto-document confirms only a single blank field without reading any menus', async (t) => {
  const image = 'sha256:' + 'b'.repeat(64)
  const target = '/usr/bin/mousepad'
  const imageGrant = ['--linux-image', image]
  const flags = [...imageGrant, '--auto-document']
  const identity = { initial, approval, image, candidates: [localized.candidates[0]] }
  const preview = { ...autoDocument, discovery: { mode: 'document', menus: [] } }
  const service = { ...documentService, identity: { ...identity, trials: [documentTrial] } }
  const run = await desktopPreview(t, identity, { preview, service })
  const cancelled = await run('\n', flags, target)
  assert.deepEqual(cancelled.grants, [])
  assert.match(cancelled.stdout, /空白文档.*不读取菜单[\s\S]*输入 OPEN/)
  for (const input of ['OPEN\n\n', 'OPEN\n1\nTRIAL\n'])
    assert.deepEqual((await run(input, flags, target)).grants, [flags])
  const result = await run('OPEN\nTRIAL\n\n', flags, target)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.grants, [
    flags,
    [
      ...imageGrant,
      '--approve-visible',
      approval,
      '--allow-tool',
      documentName,
      '--confirm-edit',
      '--confirm-trials',
    ],
  ])
  assert.match(
    result.stdout,
    /A2m Sample[\s\S]*输入 TRIAL[\s\S]*可用工具 desktop_read · desktop_set_text/,
  )
  assert.doesNotMatch(result.stdout, /控件编号|live:\/\/session|desktop_menu_/)
  const excessive = await desktopPreview(t, identity, {
    preview,
    service: { ...service, actions: [...service.actions, 'desktop_set_other'] },
  })
  const rejected = await excessive('OPEN\nTRIAL\n任务\n', flags, target)
  assert.match(rejected.stderr, /已撤下/)
  assert.equal(rejected.published, false)
  assert.deepEqual(rejected.agent, [])
})

test('connect desktop --auto-document refuses competing routes and cannot upgrade a read fallback', async (t) => {
  const flags = ['--auto-document']
  const run = await desktopPreview(t, {}, { preview: { discovery: { mode: 'read', menus: [] } } })
  const read = await run('OPEN\nTRIAL\n', flags)
  assert.equal(read.status, 0, read.stderr)
  assert.deepEqual(read.grants, [flags])
  assert.doesNotMatch(read.stdout, /输入 TRIAL|控件编号|输入任务/)
  for (const extra of [automatic, ['--menus'], ['--menu', 'Edit'], ['--window'], [fields], []]) {
    const result = await run(
      'OPEN\nTRIAL\n',
      [...flags, ...extra],
      extra.length ? 'Board.app' : 'index.html',
    )
    assert.notEqual(result.status, 0)
    assert.deepEqual(result.grants, [])
  }
  for (const [identity, preview] of [
    [documentView, autoDocument],
    [{ candidates: keys }, autoPad],
    [
      { candidates: [localized.candidates[0], keys[0]], initial },
      { ...autoDocument, discovery: { mode: 'document', menus: [] } },
    ],
  ]) {
    const unsafe = await desktopPreview(t, identity, { preview })
    const refused = await unsafe('OPEN\nTRIAL\n', flags)
    assert.notEqual(refused.status, 0)
    assert.deepEqual(refused.grants, [flags])
    assert.doesNotMatch(refused.stdout, /输入 TRIAL/)
  }
})

const auxiliary = (title, role) => ({
  name: 'desktop_set_' + title.toLowerCase(),
  title,
  control: { kind: 'text', role, label: title },
})
const findField = auxiliary('Find', 'ENTRY')
const replaceField = auxiliary('Replace', 'TEXT')
const guardedWindow = {
  initial,
  approval,
  candidates: [findField, localized.candidates[0], replaceField],
}
const guard = {
  fields: [findField, replaceField].map(({ name, title }) => ({ name, title })),
  statusLines: 2,
  sample: 'A2m Sample\nLine 2',
}
const guardedPreview = {
  discovery: { mode: 'document', menus: [] },
  documentProposal: { ...autoDocument.documentProposal, guard },
}
const documentEvidence = {
  guard,
  repeats: 2,
  second: '3'.repeat(64),
  status: { slot: 17, pattern: '4'.repeat(64) },
}
const guardedIdentity = { ...guardedWindow, trials: [documentTrial], documentEvidence }
const guardedService = { actions: documentService.actions, identity: guardedIdentity }
const documentFlag = ['--auto-document']

test('connect desktop --auto on Linux asks for TRIAL without granting a menu or auxiliary field', async (t) => {
  const target = '/usr/bin/notebook'
  const flags = [...image, ...automatic]
  const doc = localized.candidates[0]
  const body = { ...doc, control: { ...doc.control, role: 'TEXT' } }
  const plain = { ...autoDocument, discovery: { mode: 'document', menus: [] } }
  for (const [preview, candidates, grant] of [
    [plain, [body], ['--approve-visible', approval, '--allow-tool', documentName]],
    [
      guardedPreview,
      [findField, body, replaceField],
      ['--auto-document', '--approve-document', approval],
    ],
  ]) {
    const identity = { initial, approval, image: image[1], candidates }
    const service = {
      ...documentService,
      identity: {
        ...identity,
        trials: [documentTrial],
        ...(preview.documentProposal.guard && { documentEvidence }),
      },
    }
    const run = await desktopPreview(t, identity, { preview, service })
    assert.deepEqual((await run('OPEN\n\n', flags, target)).grants, [flags])
    const result = await run('OPEN\nTRIAL\n\n', flags, target)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.grants, [
      flags,
      [...image, ...grant, '--confirm-edit', '--confirm-trials'],
    ])
    assert.match(
      result.stdout,
      /仅试写空白文档[\s\S]*输入 TRIAL[\s\S]*可用工具 desktop_read · desktop_set_text/,
    )
  }

  for (const [identity, preview] of [
    [{ candidates: [body], menus: ['Edit'] }, plain],
    [{ candidates: [body, localized.candidates[1]] }, plain],
    [{ candidates: [body, findField] }, plain],
    [{ candidates: [{ ...body, control: { ...body.control, role: 'BUTTON' } }] }, plain],
    [{ candidates: [body, findField] }, guardedPreview],
    [
      { candidates: [findField, body, replaceField], menus: ['Edit'] },
      {
        ...guardedPreview,
        discovery: { mode: 'document', menus: ['Edit'] },
      },
    ],
  ]) {
    const run = await desktopPreview(t, { initial, ...identity }, { preview })
    const result = await run('OPEN\nTRIAL\n', flags, target)
    assert.notEqual(result.status, 0)
    assert.deepEqual(result.grants, [flags])
    assert.doesNotMatch(result.stdout, /输入 TRIAL/)
  }
  const mac = await desktopPreview(t, { initial, candidates: [body] }, { preview: plain })
  const rejected = await mac('OPEN\nTRIAL\n', automatic)
  assert.notEqual(rejected.status, 0)
  assert.deepEqual(rejected.grants, [automatic])
  assert.doesNotMatch(rejected.stdout, /输入 TRIAL/)
})

test('connect desktop --auto and --auto-document verify the Linux header but never grant its buttons', async (t) => {
  const { automaticPreview, documentPreview, inspect } = await import('../dist/live/desktop.js')
  const { control } = await import('../dist/live/desktop-host.js')
  const { hash } = await import('../dist/live/local.js')
  const target = '/usr/bin/gedit'
  const fixed = { identifier: '', disabled: false }
  const paths = [
    [0, 1, 0, 1],
    [0, 1, 0, 2],
    [0, 1, 0, 3],
    [0, 1, 1],
    [0, 1, 2],
    [0, 1, 5, 0],
    [0, 1, 5, 1],
  ]
  const buttons = ['Minimize', 'Maximize', 'Close', 'Save', 'Menu', 'Open', 'Menu'].map(
    (label, i) => ({
      ...fixed,
      label,
      path: paths[i],
      kind: 'press',
      ...(label === 'Menu' ? { role: 'TOGGLE_BUTTON', value: false } : { role: 'BUTTON' }),
    }),
  )
  const body = {
    ...fixed,
    label: 'Document',
    role: 'TEXT',
    kind: 'multiline',
    value: '',
    path: [1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0],
  }
  function draft(value = '') {
    const caption = (value ? '*' : '') + 'Untitled Document 1'
    return {
      title: caption + ' - gedit',
      lines: [caption],
      controls: [...buttons, { ...body, value }].map((c) => control.parse(c)),
    }
  }
  const stamp = (value) => hash(JSON.stringify(draft(value)))
  const view = draft()
  const initial = stamp()
  const identity = { approval, initial, image: image[1], candidates: inspect(view) }
  const preview = documentPreview(view)
  const auto = (v) => automaticPreview(v, approval, { file: target, linux: {} })
  assert.deepEqual(auto(view), preview)
  const single = { ...view, controls: [...buttons.slice(0, -1), body] }
  assert.equal(auto(single).discovery.mode, 'document')
  assert.deepEqual(auto(single), documentPreview(single))
  const { name, guard: headerGuard } = preview.documentProposal
  assert.equal(name, 'desktop_set_document')
  assert.deepEqual(headerGuard.header.buttons, buttons)
  const evidence = {
    repeats: 2,
    second: stamp(headerGuard.sample),
    guard: headerGuard,
    status: { header: true },
  }
  const trial = { ...documentTrial, name, before: initial, after: stamp(sample) }
  const service = {
    actions: ['desktop_read', name],
    identity: { ...identity, trials: [trial], documentEvidence: evidence },
  }
  const run = await desktopPreview(t, identity, { preview, service })
  for (const flags of [automatic, documentFlag]) {
    const start = [...image, ...flags]
    const result = await run('OPEN\nTRIAL\n\n', start, target)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.grants, [
      start,
      [
        ...image,
        '--auto-document',
        '--approve-document',
        approval,
        '--confirm-edit',
        '--confirm-trials',
      ],
    ])
    assert.match(result.stdout, /标题栏.*按钮.*不会点击.*Menu.*Menu[\s\S]*输入 TRIAL/)
  }
  const flags = [...image, ...automatic]
  // These remain structurally valid and leave the candidate list unchanged.
  const renamed = structuredClone(preview)
  renamed.documentProposal.guard.header.title = 'Untitled Document 1 - Editor'
  const moved = structuredClone(preview)
  moved.documentProposal.guard.header.buttons[4].path = [0, 9]
  for (const [expected, report] of [
    [identity, renamed],
    [identity, moved],
    [{ ...identity, candidates: identity.candidates.slice(1) }, preview],
    [
      { ...identity, menus: ['Edit'] },
      { ...preview, discovery: { mode: 'document', menus: ['Edit'] } },
    ],
  ]) {
    const fake = await desktopPreview(t, expected, { preview: report })
    const result = await fake('OPEN\nTRIAL\n', flags, target)
    assert.notEqual(result.status, 0)
    assert.deepEqual(result.grants, [flags])
    assert.doesNotMatch(result.stdout, /输入 TRIAL/)
  }
  for (const change of [
    { trials: [{ ...trial, after: stamp('Other') }] },
    { documentEvidence: { ...evidence, second: stamp('Wrong\nResult') } },
    { documentEvidence: { ...evidence, status: documentEvidence.status } },
  ]) {
    const wrong = { ...service, identity: { ...service.identity, ...change } }
    const failed = await desktopPreview(t, identity, { preview, service: wrong })
    const result = await failed('OPEN\nTRIAL\n任务\n', flags, target)
    assert.match(result.stderr, /已撤下/)
    assert.equal(result.published, false)
    assert.deepEqual(result.agent, [])
  }

  const mac = await desktopPreview(t, { ...identity, image: undefined }, { preview })
  const rejected = await mac('OPEN\nTRIAL\n', documentFlag)
  assert.notEqual(rejected.status, 0)
  assert.deepEqual(rejected.grants, [documentFlag])
  assert.doesNotMatch(rejected.stdout, /输入 TRIAL/)
})

test('connect desktop --auto-document reviews both samples and never grants auxiliary fields', async (t) => {
  const run = await desktopPreview(t, guardedWindow, {
    preview: guardedPreview,
    service: guardedService,
  })
  const cancelled = await run('OPEN\n\n', documentFlag)
  assert.deepEqual(cancelled.grants, [documentFlag])
  assert.match(
    cancelled.stdout,
    /两轮.*A2m Sample\\nLine 2[\s\S]*2 行状态.*不对外公开[\s\S]*Find[\s\S]*Replace[\s\S]*输入 TRIAL/,
  )
  const result = await run('OPEN\nTRIAL\n\n', documentFlag)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.grants, [
    documentFlag,
    ['--auto-document', '--approve-document', approval, '--confirm-edit', '--confirm-trials'],
  ])
  assert.match(result.stdout, /可用工具 desktop_read · desktop_set_text/)
  assert.doesNotMatch(result.stdout, /输入控件编号|live:\/\/session/)
})

test('connect desktop --auto-document rejects inconsistent guards before asking to write', async (t) => {
  const { documentProposal } = guardedPreview
  for (const [identity, preview] of [
    ...[
      { fields: [] },
      { fields: guard.fields.slice().reverse() },
      { statusLines: 0 },
      { statusLines: 5 },
      { sample: 'Another sample' },
      { extra: true },
    ].map((patch) => [
      guardedWindow,
      {
        ...guardedPreview,
        documentProposal: { ...documentProposal, guard: { ...guard, ...patch } },
      },
    ]),
    ...[{ role: 'BUTTON' }, { kind: 'multiline' }, { value: 'occupied' }].map((patch) => [
      {
        ...guardedWindow,
        candidates: [
          { ...findField, control: { ...findField.control, ...patch } },
          ...guardedWindow.candidates.slice(1),
        ],
      },
      guardedPreview,
    ]),
  ]) {
    const run = await desktopPreview(t, identity, { preview })
    const result = await run('OPEN\nTRIAL\n', documentFlag)
    assert.notEqual(result.status, 0)
    assert.deepEqual(result.grants, [documentFlag])
    assert.doesNotMatch(result.stdout, /输入 TRIAL/)
  }
})

test('connect desktop --auto-document withdraws unverified status evidence and excess permissions', async (t) => {
  const { status } = documentEvidence
  for (const service of [
    { ...guardedService, actions: [...guardedService.actions, findField.name] },
    ...[
      { trials: [{ ...documentTrial, revealed: ['Other'] }] },
      { documentEvidence: undefined },
      ...[
        { repeats: 1 },
        { guard: { ...guard, statusLines: 1 } },
        { second: initial },
        { second: documentTrial.after },
        { second: 'invalid' },
        { status: { ...status, slot: 4096 } },
        { status: { ...status, slot: 1.5 } },
        { status: { ...status, pattern: 'invalid' } },
        { extra: true },
      ].map((patch) => ({ documentEvidence: { ...documentEvidence, ...patch } })),
    ].map((patch) => ({ ...guardedService, identity: { ...guardedIdentity, ...patch } })),
  ]) {
    const run = await desktopPreview(t, guardedWindow, { preview: guardedPreview, service })
    const result = await run('OPEN\nTRIAL\n任务\n', documentFlag)
    assert.match(result.stderr, /已撤下/)
    assert.equal(result.published, false)
    assert.deepEqual(result.agent, [])
  }
})

test('connect desktop --auto only tries the exact blank document and publishes no menu or export', async (t) => {
  const run = await desktopPreview(t, documentView, {
    preview: autoDocument,
    service: documentService,
  })
  const refused = await run('OPEN\n1\nTRIAL\n', automatic)
  assert.deepEqual(refused.grants, [automatic])
  assert.deepEqual(refused.agent, [])
  const result = await run('OPEN\nTRIAL\n\n', automatic)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.grants, [
    automatic,
    [
      '--menu=' + rootMenu,
      '--approve-visible',
      approval,
      '--allow-tool',
      documentName,
      '--confirm-edit',
      '--confirm-trials',
    ],
  ])
  assert.match(
    result.stdout,
    /仅试写空白文档.*Editor.*A2m Sample[\s\S]*不点菜单，不保存[\s\S]*输入 TRIAL[\s\S]*可用工具 desktop_read · desktop_set_text/,
  )
  assert.doesNotMatch(result.stdout, /控件编号|live:\/\/session|desktop_menu_/)
})

test('connect desktop --auto refuses ambiguous documents and withdraws changed, missing or excessive trial evidence', async (t) => {
  const { documentProposal } = autoDocument
  const control = localized.candidates[0].control
  for (const [identity, preview] of [
    [
      documentView,
      { ...autoDocument, documentProposal: { ...documentProposal, sample: 'hidden' } },
    ],
    [documentView, { ...autoDocument, documentProposal: { ...documentProposal, title: 'Other' } }],
    [documentView, { ...autoDocument, discovery: { mode: 'document', menus: [] } }],
    [{ ...documentView, candidates: [...localized.candidates, keys[0]] }, autoDocument],
    ...[{ kind: 'text' }, { value: 'occupied' }, { disabled: true }].map((change) => [
      {
        ...documentView,
        candidates: [{ ...localized.candidates[0], control: { ...control, ...change } }],
      },
      autoDocument,
    ]),
  ]) {
    const run = await desktopPreview(t, identity, { preview })
    const result = await run('OPEN\nTRIAL\n', automatic)
    assert.notEqual(result.status, 0)
    assert.deepEqual(result.grants, [automatic])
    assert.doesNotMatch(result.stdout, /输入 TRIAL/)
  }
  for (const service of [
    { ...documentService, actions: [...documentService.actions, localized.candidates[1].name] },
    { ...documentService, identity: { ...documentService.identity, menus: [rootMenu] } },
    ...[
      [],
      [documentTrial, documentTrial],
      ...[
        { name: 'other' },
        { sample: 'other' },
        { changed: false },
        { before: '3'.repeat(64) },
        { after: initial },
      ].map((patch) => [{ ...documentTrial, ...patch }]),
    ].map((trials) => ({ ...documentService, identity: { ...documentView, trials } })),
  ]) {
    const run = await desktopPreview(t, documentView, { preview: autoDocument, service })
    const result = await run('OPEN\nTRIAL\n任务\n', automatic)
    assert.match(result.stderr, /已撤下/)
    assert.equal(result.published, false)
    assert.deepEqual(result.agent, [])
  }
})

const settingsFlag = '--discover-settings'
const settingsView = {
  approval,
  initial,
  candidates: [
    {
      name: 'desktop_set_zoom',
      title: 'Zoom',
      control: { label: 'Zoom', kind: 'range', min: -2, max: 10 },
    },
    { name: 'desktop_set_lines', title: '行号', control: { label: '行号', kind: 'check' } },
    {
      name: 'desktop_press_grid',
      title: 'View › Grid',
      control: { label: 'Grid', groups: ['View'], kind: 'press', role: 'TOGGLE_BUTTON' },
    },
  ],
}
const [zoom, lines, grid] = suggestionItems(...settingsView.candidates)
const settingsProposal = {
  approval: '9'.repeat(64),
  controls: [
    { ...zoom, tool: zoom.name, kind: 'integer', min: -2, max: 10, initial: 4, samples: [-2, 10] },
    { ...lines, tool: lines.name, kind: 'boolean', initial: false, samples: [true] },
    { ...grid, tool: 'desktop_set_grid', kind: 'boolean', initial: true, samples: [false] },
  ],
}
const settingsEvidence = {
  repeats: 2,
  trials: settingsProposal.controls.map(({ tool, initial: value, samples }, i) => ({
    tool,
    initial: value,
    samples,
    states: [initial, ...samples.map((_, j) => String(2 + i * 2 + j).repeat(64)), initial],
  })),
}
const settingsActions = ['desktop_read', ...settingsProposal.controls.map((c) => c.tool)]
const settingsService = {
  actions: settingsActions,
  identity: { ...settingsView, settingsProposal, settingsEvidence },
}
const settingsScope = [
  settingsFlag,
  '--approve-settings',
  settingsProposal.approval,
  '--confirm-edit',
  '--confirm-trials',
]

test('connect desktop settings reviews values and restores each control via direct and --auto routes', async (t) => {
  for (const flags of [[settingsFlag], automatic]) {
    const preview =
      flags === automatic
        ? { discovery: { mode: 'settings', menus: [] }, settingsProposal }
        : { settingsProposal }
    const run = await desktopPreview(t, settingsView, { preview, service: settingsService })
    assert.deepEqual((await run('\n', flags)).grants, [])
    const denied = await run('OPEN\nPROBE\nTRIAL\n', flags)
    assert.equal(denied.status, 0, denied.stderr)
    assert.deepEqual(denied.grants, [flags])
    assert.deepEqual(denied.agent, [])
    const result = await run('OPEN\nTRIAL\n\n', flags)
    assert.equal(result.status, 0, result.stderr)
    assert.ok(result.published)
    assert.deepEqual(result.grants, [flags, settingsScope])
    const notice = result.stdout.split('输入 TRIAL')[0]
    for (const { title, tool, initial, samples } of settingsProposal.controls) {
      assert.ok(notice.includes(JSON.stringify(title)))
      assert.ok(notice.includes(JSON.stringify(tool)))
      assert.ok(notice.includes('当前值 ' + initial + ' 试验值 ' + JSON.stringify(samples)))
    }
    assert.match(notice, /改变设置.*恢复初始值.*两轮/)
    assert.ok(result.stdout.includes('可用工具 ' + settingsActions.join(' · ')))
    assert.doesNotMatch(result.stdout, /desktop_press_grid|live:\/\/session|控件编号|输入 PROBE/)
  }
})

test('connect desktop settings stays read-only without a proposal and rejects incompatible scopes', async (t) => {
  const run = await desktopPreview(t, {}, { preview: { settingsProposal: null } })
  const read = await run('OPEN\nTRIAL\n目标\n', [...image, settingsFlag], '/usr/bin/Board')
  assert.equal(read.status, 0, read.stderr)
  assert.deepEqual(read.grants, [[...image, settingsFlag]])
  assert.match(read.stdout, /只读服务[\s\S]*可用工具 desktop_read/)
  assert.doesNotMatch(read.stdout, /输入 TRIAL|输入任务/)
  assert.deepEqual(read.agent, [])
  for (const extra of [
    automatic,
    [fields],
    [discoverOps],
    [effectFlag],
    ['--menus'],
    ['--menu', 'Edit'],
    ['--model', 'local'],
    suggestionFlags,
    ['--discover-task', 'lesson.json'],
    ['--learn-text'],
    [],
  ]) {
    const bad = await run(
      'OPEN\nTRIAL\n',
      [settingsFlag, ...extra],
      extra.length ? 'Board.app' : 'index.html',
    )
    assert.notEqual(bad.status, 0)
    assert.deepEqual(bad.grants, [])
    assert.doesNotMatch(bad.stdout, /输入 OPEN/)
  }
})

test('connect desktop settings rejects wrong toggles, duplicate tools and invalid sample domains before TRIAL', async (t) => {
  const [number, check, toggle] = settingsProposal.controls
  const collision = {
    ...grid,
    name: 'desktop_press_lines',
    control: settingsView.candidates[2].control,
  }
  const direct = (...controls) => ({ settingsProposal: { ...settingsProposal, controls } })
  const other = (button) => ({
    ...settingsView,
    candidates: [...settingsView.candidates.slice(0, 2), button],
  })
  for (const [view, preview] of [
    [settingsView, { settingsProposal: { ...settingsProposal, approval } }],
    [settingsView, { settingsProposal, edit: true }],
    [settingsView, { settingsProposal, operationProposal: keypad }],
    [{ ...settingsView, menus: [] }, { settingsProposal }],
    [other({ ...grid, control: { ...collision.control, role: 'PUSH_BUTTON' } }), direct(toggle)],
    [other(collision), direct(check, { ...toggle, name: collision.name, tool: check.tool })],
    [other(collision), direct({ ...toggle, name: collision.name, tool: check.tool })],
    [settingsView, direct(check, check)],
    [settingsView, direct()],
    [settingsView, direct(...Array(9).fill(check))],
    ...[
      { title: 'Changed' },
      { min: 0 },
      { max: 11 },
      { initial: 11 },
      { kind: 'boolean' },
      { tool: 'desktop_set_other' },
      ...[[1], [1, 1], [1, 4], [1, -3], [1, 11], [1, 2.5], ['1', 2]].map((samples) => ({
        samples,
      })),
    ].map((patch) => [settingsView, direct({ ...number, ...patch })]),
    ...[{ min: 0 }, { samples: [false] }, { samples: [1] }, { initial: 0 }, { extra: true }].map(
      (patch) => [settingsView, direct({ ...check, ...patch })],
    ),
  ]) {
    const run = await desktopPreview(t, view, { preview })
    const result = await run('OPEN\nTRIAL\n', [settingsFlag])
    assert.notEqual(result.status, 0, JSON.stringify(preview))
    assert.deepEqual(result.grants, [[settingsFlag]])
    assert.doesNotMatch(result.stdout, /输入 TRIAL|当前值 4/)
  }
})

test('connect desktop settings withdraws unverified tools on trial, window or restoration drift', async (t) => {
  const { trials } = settingsEvidence
  const [first, next] = trials
  const [start, a, b] = first.states
  const changed = (patch) => ({
    ...settingsService,
    identity: { ...settingsService.identity, ...patch },
  })
  for (const service of [
    { ...settingsService, actions: [...settingsActions, grid.name] },
    { ...settingsService, actions: settingsActions.slice(0, -1) },
    changed({ initial: a }),
    changed({ trials: [] }),
    changed({ settingsProposal: null }),
    changed({ settingsEvidence: { ...settingsEvidence, repeats: 1 } }),
    ...[
      trials.slice(1),
      trials.toReversed(),
      ...[
        { tool: next.tool },
        { initial: 3 },
        { samples: [1, 2] },
        ...[
          [start, a, b, a],
          [a, b, a, start],
          [start, a, a, start],
          [start, a, start, start],
          [start, b, start],
          [start, a, 'bad', start],
        ].map((states) => ({ states })),
      ].map((patch) => trials.with(0, { ...first, ...patch })),
    ].map((trials) => changed({ settingsEvidence: { repeats: 2, trials } })),
  ]) {
    const run = await desktopPreview(t, settingsView, { preview: { settingsProposal }, service })
    const result = await run('OPEN\nTRIAL\n目标\n', [settingsFlag])
    assert.deepEqual(result.grants, [[settingsFlag], settingsScope])
    assert.match(result.stderr, /已撤下/)
    assert.equal(result.published, false)
    assert.deepEqual(result.agent, [])
  }
})

const stepperFlag = '--discover-stepper'
const stepperView = {
  approval,
  initial,
  candidates: ['Increase', 'Decrease'].map((action, i) => ({
    name: 'desktop_press_' + action.toLowerCase() + '_bpm',
    title: action + ' BPM',
    control: { kind: 'press', role: 'BUTTON', label: action + ' BPM', path: [0, 2, i] },
  })),
}
const [increase, decrease] = suggestionItems(...stepperView.candidates)
const stepperProposal = {
  approval: 'e'.repeat(64),
  title: 'BPM',
  tool: 'desktop_set_bpm',
  initial: 100,
  increase,
  decrease,
}
const stepperEvidence = {
  repeats: 2,
  step: 3,
  min: 64,
  max: 136,
  states: [...'123214541'].map((s) => s.repeat(64)),
}
const stepperService = {
  actions: ['desktop_read', stepperProposal.tool],
  identity: { ...stepperView, stepperProposal, stepperEvidence },
}
const stepperScope = [
  stepperFlag,
  '--approve-stepper',
  stepperProposal.approval,
  '--confirm-edit',
  '--confirm-trials',
]

test('connect desktop stepper confirms both buttons and publishes just one bounded setting', async (t) => {
  for (const flags of [[stepperFlag], automatic]) {
    const preview = {
      stepperProposal,
      ...(flags === automatic && { discovery: { mode: 'stepper', menus: [] } }),
    }
    const run = await desktopPreview(t, stepperView, { preview, service: stepperService })
    const cancelled = await run('OPEN\nTRIAL 1\n目标\n', flags)
    assert.equal(cancelled.status, 0, cancelled.stderr)
    assert.deepEqual(cancelled.grants, [flags])
    assert.deepEqual(cancelled.agent, [])
    const result = await run('OPEN\nTRIAL\n\n', flags)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(result.grants, [flags, stepperScope])
    assert.ok(result.published)
    const [before, after] = result.stdout.split('输入 TRIAL')
    assert.match(
      before,
      /desktop_set_bpm.*100[\s\S]*Increase BPM.*Decrease BPM[\s\S]*两个新实例.*增增减减减减增增.*恢复初值/,
    )
    assert.match(after, /desktop_read · desktop_set_bpm[\s\S]*步长 3.*64.*136/)
    assert.doesNotMatch(after, /desktop_press_|live:\/\/session|结果资源/)
  }
})

test('connect desktop stepper leaves a null proposal read-only and refuses mixed grants', async (t) => {
  const run = await desktopPreview(t, {}, { preview: { stepperProposal: null } })
  const read = await run('OPEN\nTRIAL\n目标\n', [...image, stepperFlag], '/usr/bin/Board')
  assert.deepEqual(read.grants, [[...image, stepperFlag]])
  assert.match(read.stdout, /已保留只读服务/)
  assert.doesNotMatch(read.stdout, /输入 TRIAL|输入任务/)
  for (const flags of [
    automatic,
    [settingsFlag],
    [fields],
    [discoverOps],
    [effectFlag],
    ['--menus'],
    ['--menu', 'Edit'],
    ['--learn-task', 'input.json'],
    suggestionFlags,
    [],
  ]) {
    const denied = await run(
      'OPEN\nTRIAL\n',
      [stepperFlag, ...flags],
      flags.length ? 'Board.app' : 'index.html',
    )
    assert.notEqual(denied.status, 0)
    assert.deepEqual(denied.grants, [])
  }
})

test('connect desktop stepper rejects ambiguous, mismatched or non-sibling buttons before trials', async (t) => {
  const [up, down] = stepperView.candidates
  const direct = (patch = {}) => ({ stepperProposal: { ...stepperProposal, ...patch } })
  const pair = (...candidates) => ({ ...stepperView, candidates })
  const lower = {
    ...down,
    title: 'Decrease bpm',
    control: { ...down.control, label: 'Decrease bpm' },
  }
  for (const [view, preview] of [
    [stepperView, { stepperProposal, settingsProposal }],
    [stepperView, { ...direct(), edit: true }],
    ...[
      { approval },
      { title: 'Speed' },
      { initial: 1.5 },
      { initial: 1e16 },
      { tool: 'desktop_set_other' },
      { increase: decrease },
      { increase: { ...increase, extra: true } },
    ].map((patch) => [stepperView, direct(patch)]),
    [pair(up, lower), direct({ decrease: { ...decrease, title: lower.title } })],
    [pair(up, down, { ...keys[0], name: stepperProposal.tool }), direct()],
    [
      pair(up, down, {
        ...up,
        name: 'desktop_press_extra',
        title: 'Increase Speed',
        control: { ...up.control, label: 'Increase Speed' },
      }),
      direct(),
    ],
    ...[
      { role: 'TOGGLE_BUTTON' },
      { kind: 'check' },
      { disabled: true },
      { value: false },
      { groups: ['Layer'] },
      { path: [] },
      { path: [0, 3, 1] },
      { path: up.control.path },
    ].map((patch) => [pair(up, { ...down, control: { ...down.control, ...patch } }), direct()]),
  ]) {
    const run = await desktopPreview(t, view, { preview })
    const denied = await run('OPEN\nTRIAL\n', [stepperFlag])
    assert.notEqual(denied.status, 0, JSON.stringify(preview))
    assert.deepEqual(denied.grants, [[stepperFlag]])
    assert.doesNotMatch(denied.stdout, /输入 TRIAL/)
  }
})

test('connect desktop stepper withdraws extra actions and proofs that do not retrace the same five states', async (t) => {
  const changed = (patch) => ({
    ...stepperService,
    identity: { ...stepperService.identity, ...patch },
  })
  const { states } = stepperEvidence
  for (const service of [
    { ...stepperService, actions: [...stepperService.actions, increase.name] },
    changed({ trials: [] }),
    changed({ stepperProposal: { ...stepperProposal, approval } }),
    changed({ initial: states[1] }),
    changed({ stepperEvidence: null }),
    ...[
      { repeats: 1 },
      { step: 0, min: 100, max: 100 },
      { step: 0.5, min: 94, max: 106 },
      { min: 63 },
      { max: 135 },
      ...[
        states.slice(0, 8),
        states.with(8, states[1]),
        states.with(3, states[2]),
        states.with(4, states[5]),
        states.with(6, states[2]),
        states.with(6, 'bad'),
      ].map((states) => ({ states })),
    ].map((patch) => changed({ stepperEvidence: { ...stepperEvidence, ...patch } })),
  ]) {
    const run = await desktopPreview(t, stepperView, { preview: { stepperProposal }, service })
    const result = await run('OPEN\nTRIAL\n任务\n', [stepperFlag])
    assert.deepEqual(result.grants, [[stepperFlag], stepperScope])
    assert.match(result.stderr, /已撤下/)
    assert.equal(result.published, false)
    assert.deepEqual(result.agent, [])
  }
})

const choiceFlag = '--discover-choice'
const choiceScope = [
  choiceFlag,
  '--approve-choice',
  'f'.repeat(64),
  '--confirm-edit',
  '--confirm-trials',
]
function choiceFixture(role = 'TOGGLE_BUTTON', withStepper = true) {
  const toggle = role === 'TOGGLE_BUTTON'
  const title = toggle ? 'Time' : 'Option'
  const labels = toggle ? ['2/4 Time', '3/4 Time', '4/4 Time', '6/8 Time'] : ['早上', '下午']
  const buttons = labels.map((label, i) => ({
    name: 'desktop_press_' + (toggle ? label.replace(/[/ ]/g, '_').toLowerCase() : 'period_' + i),
    title: label,
    control: { kind: toggle ? 'press' : 'radio', role, label, path: [0, 3, i] },
  }))
  const candidates = withStepper ? [...stepperView.candidates, ...buttons] : buttons
  const view = { approval, initial, candidates }
  const proposal = {
    approval: choiceScope[2],
    title,
    tool: 'desktop_select_' + title.toLowerCase(),
    initial: labels.at(-2),
    options: suggestionItems(...buttons),
    ...(withStepper && { stepper: stepperProposal }),
  }
  const states = [initial, ...labels.slice(1).map((_, i) => String(i + 6).repeat(64)), initial]
  const combined = [initial, states[1], '9'.repeat(64), stepperEvidence.states[1], initial]
  const proof = { repeats: 2, states, ...(withStepper && { combined }) }
  const service = {
    actions: ['desktop_read', proposal.tool, ...(withStepper ? [stepperProposal.tool] : [])],
    identity: {
      ...view,
      choiceProposal: proposal,
      choiceEvidence: proof,
      ...(withStepper && { stepperProposal, stepperEvidence }),
    },
  }
  return { view, proposal, proof, service }
}

test('connect desktop choice reviews every option and any joint trial under just one approval', async (t) => {
  for (const fixture of [
    choiceFixture(),
    choiceFixture('RADIO_BUTTON', false),
    choiceFixture('AXRadioButton', false),
  ]) {
    const { view, proposal, service } = fixture
    for (const flags of [[choiceFlag], automatic]) {
      const preview = {
        choiceProposal: proposal,
        ...(flags === automatic && { discovery: { mode: 'choice', menus: [] } }),
      }
      const run = await desktopPreview(t, view, { preview, service })
      const declined = await run('OPEN\nTRIAL 1\n目标\n', flags)
      assert.deepEqual(declined.grants, [flags])
      assert.deepEqual(declined.agent, [])
      const result = await run('OPEN\nTRIAL\n\n', flags)
      assert.equal(result.status, 0, result.stderr)
      assert.deepEqual(result.grants, [flags, choiceScope])
      assert.ok(result.published)
      const [before, after] = result.stdout.split('输入 TRIAL')
      assert.ok(
        before.includes(proposal.tool) && before.includes('当前值 "' + proposal.initial + '"'),
      )
      for (const option of proposal.options)
        assert.ok(before.includes(option.title) && before.includes(option.name))
      assert.match(before, /两个新实例.*切换.*恢复原选项/)
      assert.ok(after.includes('可用工具 ' + service.actions.join(' · ')))
      assert.doesNotMatch(after, /desktop_press_|live:\/\/session|结果资源/)
      if (proposal.stepper) {
        assert.match(
          before,
          /desktop_set_bpm.*100[\s\S]*增增减减减减增增[\s\S]*首个非初始选项、增加一步、恢复原选项、减少一步/,
        )
        assert.match(after, /步长 3.*64.*136/)
      } else assert.doesNotMatch(result.stdout, /desktop_set_bpm|增加一步|步长/)
    }
  }
})

test('connect desktop choice leaves the empty preview read-only and requires exclusive scope', async (t) => {
  const run = await desktopPreview(t, {}, { preview: { choiceProposal: null } })
  const read = await run('OPEN\nTRIAL\n目标\n', [...image, choiceFlag], '/usr/bin/Board')
  assert.deepEqual(read.grants, [[...image, choiceFlag]])
  assert.match(read.stdout, /已保留只读服务/)
  assert.doesNotMatch(read.stdout, /输入 TRIAL|输入任务/)
  for (const flags of [
    automatic,
    [stepperFlag],
    [settingsFlag],
    [fields],
    [discoverOps],
    ['--menu', 'Edit'],
    [],
  ]) {
    const result = await run(
      'OPEN\nTRIAL\n',
      [choiceFlag, ...flags],
      flags.length ? 'Board.app' : 'index.html',
    )
    assert.notEqual(result.status, 0)
    assert.deepEqual(result.grants, [])
  }
})

test('connect desktop choice rejects partial, ambiguous and inconsistent option groups before TRIAL', async (t) => {
  const { view, proposal } = choiceFixture()
  const { options, stepper } = proposal
  const direct = (patch = {}) => ({ choiceProposal: { ...proposal, ...patch } })
  const first = view.candidates[2]
  const replace = (item) => ({ ...view, candidates: view.candidates.with(2, item) })
  const alt = { ...first, title: '2/4 time', control: { ...first.control, label: '2/4 time' } }
  for (const [identity, preview] of [
    [view, { ...direct(), stepperProposal }],
    [view, { ...direct(), discovery: { mode: 'choice', menus: [] } }],
    [replace(alt), direct({ options: options.with(0, { ...options[0], title: alt.title }) })],
    [
      {
        ...view,
        candidates: [
          ...view.candidates,
          ...choiceFixture('RADIO_BUTTON', false).view.candidates.map(({ control, ...c }, i) => ({
            ...c,
            control: { ...control, path: [0, 4, i] },
          })),
        ],
      },
      direct(),
    ],
    ...[
      { initial: '5/4 Time' },
      { title: 'Option', tool: 'desktop_select_option' },
      { tool: 'desktop_select_other' },
      { approval },
      { stepper: null },
      { stepper: { ...stepper, approval: proposal.approval } },
      { stepper: { ...stepper, increase: decrease } },
      { options: options.slice(0, 1) },
      { options: options.slice(1) },
      { options: options.toReversed() },
      { options: options.with(1, options[0]) },
      { options: options.with(0, { ...options[0], extra: true }) },
    ].map((patch) => [view, direct(patch)]),
    ...[
      { kind: 'radio' },
      { role: 'BUTTON' },
      { groups: ['Layer'] },
      { disabled: true },
      { path: [1, 3, 0] },
      { path: [0, 3, 1] },
    ].map((patch) => [replace({ ...first, control: { ...first.control, ...patch } }), direct()]),
  ]) {
    const run = await desktopPreview(t, identity, { preview })
    const denied = await run('OPEN\nTRIAL\n', [choiceFlag])
    assert.notEqual(denied.status, 0, JSON.stringify(preview))
    assert.deepEqual(denied.grants, [[choiceFlag]])
    assert.doesNotMatch(denied.stdout, /输入 TRIAL/)
  }
})

test('connect desktop choice withdraws altered options, extra grants and inconsistent joint states', async (t) => {
  for (const withStepper of [true, false]) {
    const { view, proposal, service, proof } = choiceFixture('TOGGLE_BUTTON', withStepper)
    const { states, combined } = proof
    const change = (patch) => ({ ...service, identity: { ...service.identity, ...patch } })
    const patchProof = (patch) => change({ choiceEvidence: { ...proof, ...patch } })
    const joint = withStepper
      ? [
          change({ stepperProposal: { ...stepperProposal, initial: 101 } }),
          change({ stepperEvidence: { ...stepperEvidence, min: 65 } }),
          change({ choiceEvidence: { repeats: 2, states } }),
          patchProof({ combined: null }),
          ...[
            combined.with(0, states[1]),
            combined.with(1, states[2]),
            combined.with(2, states[3]),
            combined.with(2, stepperEvidence.states[2]),
            combined.with(2, 'bad'),
            combined.with(3, initial),
            combined.with(4, states[1]),
          ].map((combined) => patchProof({ combined })),
        ]
      : [
          change({ stepperProposal, stepperEvidence }),
          patchProof({ combined: choiceFixture().proof.combined }),
        ]
    for (const wrong of [
      ...joint,
      { ...service, actions: [...service.actions, increase.name] },
      change({ initial: states[1] }),
      change({ choiceProposal: { ...proposal, initial: '6/8 Time' } }),
      patchProof({ repeats: 1 }),
      ...[
        states.slice(1),
        states.with(1, states[2]),
        states.with(2, 'bad'),
        states.with(-1, states[1]),
      ].map((states) => patchProof({ states })),
    ]) {
      const run = await desktopPreview(t, view, {
        preview: { choiceProposal: proposal },
        service: wrong,
      })
      const result = await run('OPEN\nTRIAL\n目标\n', [choiceFlag])
      assert.deepEqual(result.grants, [[choiceFlag], choiceScope])
      assert.match(result.stderr, /已撤下/)
      assert.equal(result.published, false)
      assert.deepEqual(result.agent, [])
    }
  }
})

test('connect desktop --auto rejects contradictory routes, menu roots and read-only grants before trials', async (t) => {
  const pad = { candidates: keys }
  for (const [identity, preview] of [
    [pad, {}],
    [{ ...pad, image: image[1] }, autoPad],
    [pad, { ...autoPad, edit: true }],
    [pad, { ...autoPad, actions: ['desktop_read', 'desktop_add'] }],
    [pad, { ...autoPad, discovery: { mode: 'read', menus: [] } }],
    [pad, { ...autoPad, discovery: { mode: 'operations', menus: [], other: true } }],
    [pad, { ...autoPad, operationProposal: null }],
    [pad, { ...autoPad, fieldProposal }],
    [fieldIdentity, { ...autoFields, fieldProposal: null }],
    [settingsView, { discovery: { mode: 'settings', menus: [] }, settingsProposal: null }],
    [settingsView, { discovery: { mode: 'settings', menus: ['Edit'] }, settingsProposal }],
    [stepperView, { discovery: { mode: 'stepper', menus: [] }, stepperProposal: null }],
    [stepperView, { discovery: { mode: 'stepper', menus: ['Edit'] }, stepperProposal }],
    [stepperView, { discovery: { mode: 'choice', menus: [] }, choiceProposal: null }],
    [
      stepperView,
      { discovery: { mode: 'choice', menus: ['Edit'] }, choiceProposal: choiceFixture().proposal },
    ],
    [fieldIdentity, { ...autoFields, suggestions: discovered.proposal }],
    [
      { ...pad, menus: ['Edit'] },
      { ...autoPad, discovery: { mode: 'operations', menus: ['Edit'] } },
    ],
    [localized, { ...autoEditor, discovery: { mode: 'operations', menus: [] } }],
    [localized, { ...autoEditor, discovery: { mode: 'operations', menus: [rootMenu, '文件'] } }],
    [localized, { ...autoEditor, discovery: { mode: 'operations', menus: ['文件'] } }],
    [{ ...localized, menus: ['文件'] }, autoEditor],
    [{ ...localized, menus: [rootMenu, rootMenu] }, autoEditor],
    [
      { menus: ['Edit\u001b'], candidates: [] },
      { discovery: { mode: 'read', menus: ['Edit\u001b'] } },
    ],
    [localized, { discovery: { mode: 'read', menus: [rootMenu] }, taskProposal: {} }],
  ]) {
    const run = await desktopPreview(t, identity, { preview })
    const result = await run('OPEN\nTRIAL\n', automatic)
    assert.notEqual(result.status, 0, JSON.stringify(preview))
    assert.deepEqual(result.grants, [automatic])
    assert.doesNotMatch(result.stdout, /输入 PROBE|输入 TRIAL|控件编号|输入任务/)
  }
})

test('connect desktop --auto withdraws expanded services and rejects routing metadata after preview', async (t) => {
  for (const patch of [
    { extra: 'desktop_press_other' },
    { published: { ...keypad, approval: 'e'.repeat(64) } },
    { service: { store: true } },
    {
      service: {
        identity: {
          approval,
          operationProposal: keypad,
          operations: [{ name: 'desktop_add' }, { name: 'desktop_subtract' }],
          candidates: [],
        },
      },
    },
  ]) {
    const run = await desktopPreview(
      t,
      { candidates: keys },
      { preview: autoPad, proposal: keypad, ...patch },
    )
    const result = await run('OPEN\nTRIAL\n任务\n', automatic)
    assert.deepEqual(result.grants, [automatic, autoScope])
    assert.match(result.stderr, /已撤下/)
    assert.equal(result.published, false)
    assert.deepEqual(result.agent, [])
  }
  const bad = await desktopPreview(t, fieldIdentity, {
    ...discovered,
    preview: autoFields,
    probe: { discovery: autoPad.discovery },
  })
  const result = await bad('OPEN\nPROBE\nTRIAL\n', automatic)
  assert.notEqual(result.status, 0)
  assert.deepEqual(result.grants, [automatic, exploreFields])
})

test('connect desktop keeps operation discovery read-only without a suggestion or exact TRIAL', async (t) => {
  const none = await desktopPreview(t, {}, { proposal: null })
  for (const [target, extra] of [
    ['index.html', []],
    ['Board.app', ['--menus']],
    ...taskModes.map((mode) => ['Board.app', [mode, 'task.json']]),
    ...['--learn-text', '--discover-text'].map((mode) => ['Board.app', ['--menu', 'Edit', mode]]),
  ]) {
    const invalid = await none('OPEN\nTRIAL\n', [discoverOps, ...extra], target)
    assert.notEqual(invalid.status, 0)
    assert.deepEqual(invalid.grants, [])
    assert.doesNotMatch(invalid.stdout, /输入 OPEN/)
  }
  const noChoice = await none('OPEN\n1\nTRIAL\n', [discoverOps])
  assert.equal(noChoice.status, 0, noChoice.stderr)
  assert.deepEqual(noChoice.grants, [[discoverOps]])
  assert.match(noChoice.stdout, /只读服务[\s\S]*--window[\s\S]*可用工具 desktop_read/)
  assert.doesNotMatch(noChoice.stdout, /控件编号|输入 TRIAL/)
  assert.deepEqual(noChoice.agent, [])

  const run = await desktopPreview(t, { candidates: keys }, { proposal: keypad })
  const cancelled = await run('\n', [discoverOps])
  assert.deepEqual(cancelled.grants, [])
  assert.match(cancelled.stdout.split('输入 OPEN')[0], /无需示范.*确认/)
  for (const answer of ['', 'AUTO', '1', 'TRIAL 1', 'trial']) {
    const denied = await run('OPEN\n' + answer + '\nTRIAL\n', [discoverOps])
    assert.equal(denied.status, 0, denied.stderr)
    assert.deepEqual(denied.grants, [[discoverOps]])
    assert.deepEqual(denied.agent, [])
    assert.match(denied.stdout, /输入 TRIAL[\s\S]*可用工具 desktop_read/)
    assert.doesNotMatch(denied.stdout, /输入 AUTO|控件编号|desktop_add|live:\/\/session/)
  }
})

test('connect desktop reviews keypad, editor and RGB suggestions without a lesson or manual selection', async (t) => {
  const board = await desktopPreview(t, { candidates: keys }, { proposal: keypad })
  const result = await board('OPEN\nTRIAL\n试算\n', [...image, discoverOps], '/usr/bin/Board')
  assert.equal(result.status, 0, result.stderr)
  const notice = result.stdout.split('输入 TRIAL')[0]
  assert.match(notice, /计算器按键运算/)
  for (const c of keypad.controls) assert.ok(notice.includes(JSON.stringify(c.name)))
  assert.match(notice, /输入试算数字[\s\S]*仅可用于最后一步.*desktop_press_equals/)
  assert.match(notice, /合成样本.*反复.*没有外部副作用/)
  assert.doesNotMatch(notice, /输入 AUTO|控件编号/)
  assert.deepEqual(result.grants, [
    [...image, discoverOps],
    [...image, ...autoScope],
  ])
  assert.match(result.stdout, /可用工具 desktop_read · desktop_add · desktop_subtract/)
  assert.ok(result.agent.includes('--confirm-edit'))
  assert.ok(!result.agent.includes('--approve-operations') && !result.agent.includes(discoverOps))

  const editor = await desktopPreview(
    t,
    { candidates: textCandidates, menus: ['Edit'] },
    {
      proposal: operationProposal('editor', textCandidates.slice(0, 4), '处理所选文本'),
    },
  )
  const text = await editor('OPEN\nTRIAL\n\n', [discoverOps, '--menu', 'Edit'])
  assert.equal(text.status, 0, text.stderr)
  assert.match(text.stdout, /编辑器文本变换[\s\S]*Edit › Uppercase.*处理所选文本/)
  assert.doesNotMatch(text.stdout, /Edit › Trim|仅可用于最后一步/)
  assert.match(text.stdout, /可用工具 desktop_read · desktop_uppercase · desktop_lowercase/)
  assert.equal(text.stdout.match(/live:\/\/session\/export\/txt/g)?.length, 1)
  assert.deepEqual(text.grants, [
    ['--menu=Edit', discoverOps],
    ['--menu=Edit', ...autoScope],
  ])

  const rgb = await desktopPreview(
    t,
    { candidates: channels },
    {
      proposal: operationProposal('rgb', channels, '颜色分量，范围为 0 到 255'),
    },
  )
  const color = await rgb('OPEN\nTRIAL\n\n', [discoverOps])
  assert.equal(color.status, 0, color.stderr)
  assert.match(color.stdout, /RGB 颜色转换[\s\S]*desktop_set_blue.*颜色分量.*255/)
  assert.match(color.stdout, /可用工具 desktop_read · desktop_rgb_to_hex/)
  assert.deepEqual(color.grants, [[discoverOps], autoScope])
})

test('connect desktop rejects invalid operation suggestions and withdraws changed or expanded services', async (t) => {
  for (const change of [
    { kind: 'other' },
    { kind: 'editor' },
    { approval },
    { finish: 'desktop_press_unseen' },
    { controls: [keypad.controls[0], keypad.controls[0]] },
    { controls: [{ ...keypad.controls.at(-1), title: 'Other' }] },
  ]) {
    const run = await desktopPreview(
      t,
      { candidates: keys },
      { proposal: { ...keypad, ...change } },
    )
    const refused = await run('OPEN\nTRIAL\n', [discoverOps])
    assert.notEqual(refused.status, 0)
    assert.deepEqual(refused.grants, [[discoverOps]])
    assert.doesNotMatch(refused.stdout, /输入 TRIAL|输入试算数字/)
  }
  for (const change of [
    { windowApproval: 'e'.repeat(64) },
    { published: null },
    { published: { ...keypad, approval: 'c'.repeat(64) } },
    { published: { ...keypad, finish: keys[0].name } },
    { published: { ...keypad, controls: keypad.controls.slice(1) } },
    { extra: keys[0].name },
  ]) {
    const run = await desktopPreview(t, { candidates: keys }, { proposal: keypad, ...change })
    const refused = await run('OPEN\nTRIAL\n试算\n', [discoverOps])
    assert.notEqual(refused.status, 0)
    assert.deepEqual(refused.grants, [[discoverOps], autoScope])
    assert.equal(refused.published, false)
    assert.match(refused.stderr, /已撤下/)
    assert.deepEqual(refused.agent, [])
  }
})

test('connect previews exactly the declared site and only publishes links with a second grant', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-connect-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(
    join(dir, 'index.html'),
    '<link rel="stylesheet" href="shared.css"><a href="info.html">Info</a>',
  )
  await writeFile(
    join(dir, 'info.html'),
    '<link rel="stylesheet" href="shared.css"><a href="index.html">Home</a>',
  )
  await writeFile(join(dir, 'shared.css'), 'body {color: black}')
  const run = (input, ...extra) =>
    spawnSync(
      process.execPath,
      [
        resolve('examples/live/connect.mjs'),
        'index.html',
        '--headless',
        '--page',
        'info.html',
        '--asset',
        'shared.css',
        ...extra,
      ],
      { cwd: dir, input, encoding: 'utf8', timeout: 90000 },
    )
  assert.notEqual(run('\n', '--unexpected').status, 0)
  const cancel = run('\n')
  assert.equal(cancel.status, 0, cancel.stderr)
  assert.match(cancel.stdout, /info\.html/)
  assert.match(cancel.stdout, /shared\.css/)
  assert.ok(!(await readdir(dir)).includes('.any2mcp'))
  const generated = run('OPEN\nTEST\n\n')
  assert.equal(generated.status, 0, generated.stderr)
  const home = join(dir, '.any2mcp')
  const [folder] = await readdir(home)
  const load = async (mode) =>
    JSON.parse(await readFile(join(home, folder, mode, 'report.json'), 'utf8'))
  const preview = await load('view'),
    tools = await load('service')
  assert.deepEqual(preview.actions, ['web_read'])
  assert.deepEqual(tools.actions, ['web_read', 'web_open_info', 'web_open_home'])
  assert.equal(preview.identity.resourceDigest, tools.identity.resourceDigest)
  assert.match(generated.stdout, /mcp\.json/)
  const keep = run('OPEN\nSTORE\n\n')
  assert.equal(keep.status, 0, keep.stderr)
  assert.match(keep.stdout, /read-only\.mcp\.json/)
  const newFolder = (await readdir(home)).find((f) => f !== folder)
  const state = JSON.parse(await readFile(join(home, newFolder, 'service', 'data.json'), 'utf8'))
  assert.equal(state.revision, 0)
  assert.equal(state.data, null)
})

test(
  'connect restricts native trials to the reviewed interface and refuses implicit edits',
  { skip: process.env.ANY2MCP_NATIVE_CODE_TEST !== '1' },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'any2mcp-connect-native-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const editor = '/Applications/Visual Studio Code.app'
    const cli = resolve('examples/live/connect.mjs')
    const run = (app, input, ...flags) =>
      spawnSync(process.execPath, [cli, app, ...flags], {
        cwd: dir,
        input,
        encoding: 'utf8',
        timeout: 45000,
      })
    const home = join(dir, '.any2mcp')
    const cancelled = run(editor, '\n')
    assert.equal(cancelled.status, 0, cancelled.stderr)
    assert.match(cancelled.stdout, /lsp_json_format/)
    assert.doesNotMatch(cancelled.stdout, /输入 OPEN/)
    for (const value of ['TEST 100', 'TEST -1', 'OPEN', 'EXPORT'])
      assert.notEqual(run(editor, value + '\n').status, 0)
    assert.match(run(editor, 'WINDOW\n\n').stdout, /输入 OPEN/)
    assert.match(run(editor, '\n', '--window').stdout, /输入 OPEN/)
    assert.deepEqual(await readdir(dir), [])
    const generated = run(editor, 'TEST 1\n\n')
    assert.equal(generated.status, 0, generated.stderr)
    const [folder] = await readdir(home)
    const read = async (folder) =>
      JSON.parse(await readFile(join(home, folder, 'service/report.json'), 'utf8'))
    const report = await read(folder)
    assert.deepEqual(report.actions, ['native_read', 'lsp_json_format'])
    assert.equal(report.edit, false)
    const app = process.env.ANY2MCP_NATIVE_OFFICE_APP
    if (!app) return
    assert.notEqual(run(app, 'TEST\n').status, 0)
    const fresh = run(app, 'EXPORT 4\n\n')
    assert.equal(fresh.status, 0, fresh.stderr)
    const other = await read((await readdir(home)).find((n) => n !== folder))
    assert.deepEqual(other.actions, ['native_read', 'export_ods'])
    assert.equal(other.edit, true)
  },
)
