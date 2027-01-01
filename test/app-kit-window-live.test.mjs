import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { call } from '../dist/client.js'

const image = process.env.ANY2MCP_WINDOW_IMAGE
const linux = { skip: !image, timeout: 300000 }
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
const load = async (file) => JSON.parse(await readFile(file, 'utf8'))
const exec = promisify(execFile)

async function connect(server, run) {
  const client = new Client({ name: 'window-test', version: '1' })
  try {
    await client.connect(new StdioClientTransport(server))
    const { tools } = await client.listTools()
    return await run(client, tools.map((tool) => tool.name).sort())
  } finally {
    await client.close()
  }
}

async function teach(
  t,
  target,
  examples,
  { image: selected = image, options = [], openDialog, select, validate } = {},
) {
  assert.match(selected, /^sha256:[a-f0-9]{64}$/)
  async function kit(...args) {
    const { stdout } = await exec(process.execPath, [cli, 'app-kit', ...args], { signal: t.signal })
    return JSON.parse(stdout)
  }
  const root = await realpath(await mkdtemp(join(tmpdir(), 'any2mcp-window-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const preview = (dir, ...args) =>
    kit(
      'window',
      target,
      '--linux-image',
      selected,
      '--confirm-open',
      '--out',
      join(root, dir),
      ...args,
    )
  if (openDialog) {
    const menu = await preview('menu', '--menu', openDialog[0])
    const path = openDialog.join(' › ')
    assert.deepEqual(
      menu.dialogItems.find((item) => item.join(' › ') === path),
      openDialog,
    )
    assert.ok(!menu.controls.some((c) => c.title === path))
    await connect((await load(menu.author)).mcpServers.author, async (client) => {
      const catalog = await call(client, 'a2m_catalog', {})
      assert.deepEqual(catalog.dialogItems, menu.dialogItems)
      assert.match(catalog.dialogGuidance, /one blank text field/)
      await assert.rejects(
        call(client, 'a2m_plan', {
          name: 'sample',
          training: [
            { input: { n: '11' }, output: 'A' },
            { input: { n: '22' }, output: 'B' },
          ],
          heldOut: [{ input: { n: '33' }, output: 'C' }],
        }),
        /APP_KIT_WINDOW_VERIFICATION/,
      )
    })
    options = ['--open-dialog', path, '--confirm-edit']
  }
  const view = await preview('view', ...options)
  assert.deepEqual(view.dialog?.openDialog, openDialog)
  const blankDocument = options[0] === '--blank-document' ? options[1] : undefined
  const author = (await load(view.author)).mcpServers.author
  const draft = await connect(author, async (client, tools) => {
    assert.deepEqual(tools, ['a2m_catalog', 'a2m_draft', 'a2m_plan'])
    const { controls, dialog } = await call(client, 'a2m_catalog', {})
    assert.deepEqual(dialog, view.dialog)
    function control(title, ...kinds) {
      const matches = controls.filter(
        (c) => (!title || c.title === title) && kinds.includes(c.kind),
      )
      assert.equal(matches.length, 1, title)
      return matches[0].name
    }
    const title =
      blankDocument === 'file' && target !== '/usr/bin/apostrophe' ? 'Untitled.txt' : 'Document'
    const chosen = select
      ? select(control, dialog)
      : [control(view.clock ? undefined : title, 'multiline')]
    if (blankDocument) {
      assert.deepEqual(controls, [{ name: chosen[0], title, kind: 'multiline' }])
      assert.deepEqual(view.controls, controls)
    }
    const lesson = examples(chosen[0], (title) => control(title, 'menu'), chosen)
    await assert.rejects(call(client, chosen[0], { value: 'unapproved' }), /APP_KIT_TOOL/)
    await assert.rejects(call(client, 'a2m_publish', lesson), /APP_KIT_TOOL/)
    const plan = await call(client, 'a2m_plan', lesson)
    assert.equal(plan.executed, false)
    const { file, ...proposal } = await call(client, 'a2m_draft', lesson)
    assert.deepEqual(proposal, plan)
    return { file, lesson, chosen }
  })

  // Only the owner CLI approves trials. Check the image and the exact control set first.
  const record = (...args) =>
    kit('record-window', draft.file, '--out', join(root, 'service'), ...args)
  const review = await record()
  assert.equal(review.executed, false)
  assert.equal(review.preview, view.pin)
  assert.equal(review.target, target)
  assert.equal(review.image, selected)
  const { search, compose, ...lesson } = draft.lesson
  if (compose)
    lesson.training = lesson.training.map((row) => ({
      ...row,
      steps: [{ tool: compose, value: row.output }],
    }))
  assert.deepEqual(review.lesson, lesson)
  assert.deepEqual(review.clock, view.clock)
  assert.deepEqual(review.dialog, view.dialog)
  assert.equal(review.blankDocument, blankDocument)
  if (target === '/usr/bin/kate') assert.equal(review.launch, '-b')
  else if (target === '/usr/bin/apostrophe') {
    assert.match(review.launch.python, /^\/usr\/bin\/python3\.\d+$/)
    assert.match(review.launch.digest, /^[a-f0-9]{64}$/)
  } else assert.equal(review.launch, undefined)
  if (blankDocument) assert.deepEqual(review.controls, view.controls)
  if (options.includes('--selection-text')) {
    assert.match(review.selectionText, /Select All.*paste.*copy/)
    assert.deepEqual(review.controls, view.controls)
    assert.deepEqual(Object.keys(review.controls[0].selection).sort(), [
      'body',
      'copy',
      'cut',
      'paste',
      'redo',
      'selectAll',
      'undo',
    ])
  } else assert.equal(review.selectionText, undefined)
  if (!search && !lesson.training[0].steps)
    assert.deepEqual(
      review.suggestion.controls.map((c) => c.name),
      draft.chosen,
    )
  assert.deepEqual(
    review.controls.map((c) => c.name),
    search ?? draft.chosen,
  )
  assert.match(review.approval, /^[a-f0-9]{64}$/)
  await assert.rejects(
    record('--approve', review.approval, '--confirm-open', '--confirm-edit'),
    /APP_KIT_APPROVAL/,
  )
  const service = await record(
    '--approve',
    review.approval,
    '--confirm-open',
    '--confirm-edit',
    '--confirm-trials',
  )
  const name = 'desktop_task_' + draft.lesson.name
  assert.deepEqual(service.actions, ['desktop_read', name])
  const { identity } = await load(service.report)
  assert.equal(identity.backend, 'atspi')
  assert.equal(identity.image, selected)
  assert.deepEqual(identity.clock, view.clock)
  const task = identity.task
  assert.equal(task.proofs.length, 3)
  for (const [first, second] of task.proofs) {
    assert.deepEqual(first, second)
    assert.ok(first.matches.includes(task.channel))
  }
  const servers = Object.values((await load(service.config)).mcpServers)
  assert.equal(servers.length, 1)
  assert.deepEqual(servers[0].args.slice(-2), ['--linux-image', selected])
  const replay = (...cases) =>
    connect(servers[0], async (client, tools) => {
      assert.deepEqual(tools, ['desktop_read', name])
      if (validate) await validate(client, name)
      const read = () => call(client, 'desktop_read', {})
      assert.equal((await read()).text, '')
      const uri = 'live://session/export/txt'
      await assert.rejects(client.readResource({ uri }), /DESKTOP_TASK_MISSING/)
      for (const { input, output } of cases) {
        const result = await call(client, name, input)
        assert.equal(result.verification, 'repeat')
        assert.equal(result.text, output)
        const state = await read()
        assert.equal(state.text, output)
        assert.equal(state.document.uri, uri)
        const { contents } = await client.readResource({ uri })
        assert.deepEqual(Buffer.from(contents[0].blob, 'base64'), Buffer.from(output))
      }
    })
  return { task, replay, lesson: draft.lesson, clock: view.clock }
}

test(
  'App Kit replays a three-field meeting template in Mousepad after reconnecting over stdio',
  linux,
  async (t) => {
    const invite = (topic, person, day, output) => ({ input: { topic, person, day }, output })
    const { task, replay } = await teach(t, '/usr/bin/mousepad', (document) => ({
      name: 'invite',
      repeat: true,
      training: [
        invite('Launch', 'Ivy', 'Monday', 'Meeting Launch\nHost Ivy\nDay Monday'),
        invite('Design review', 'Sam', 'Friday', 'Meeting Design review\nHost Sam\nDay Friday'),
      ].map((row) => ({ ...row, steps: [{ tool: document, value: row.output }] })),
      heldOut: [invite('Roadmap', 'Lee', 'Sunday', 'Meeting Roadmap\nHost Lee\nDay Sunday')],
    }))
    assert.equal(task.plan.steps[0].kind, 'template')
    const first = invite('Budget', 'Zoë', 'Tuesday', 'Meeting Budget\nHost Zoë\nDay Tuesday')
    const second = invite('季度计划', '林', '周四', 'Meeting 季度计划\nHost 林\nDay 周四')
    await replay(first, second)
    await replay(first)
  },
)

test(
  'App Kit discovers Pluma title case from examples and three unordered controls',
  linux,
  async (t) => {
    const phrase = (words, output) => ({ input: { words }, output })
    const { task, replay, lesson } = await teach(
      t,
      '/usr/bin/pluma',
      (document, menu) => ({
        name: 'headings',
        repeat: true,
        search: [menu('Edit › Change Case › Title Case'), document, menu('Edit › Select All')],
        training: [phrase('blue moon', 'Blue Moon'), phrase('river bank', 'River Bank')],
        heldOut: [phrase('summer bay', 'Summer Bay')],
      }),
      { options: ['--menu', 'Edit'] },
    )
    const [title, document, select] = lesson.search
    assert.ok(task.search.attempts.length > 1)
    assert.deepEqual(
      task.plan.steps.map((s) => s.tool),
      [document, select, title],
    )
    await replay(phrase('new day', 'New Day'), phrase('south river park', 'South River Park'))
  },
)

for (const [editor, targetImage, options] of [
  ['focuswriter', process.env.ANY2MCP_WINDOW_QT_IMAGE, []],
  ['abiword', process.env.ANY2MCP_WINDOW_DRAFTS_IMAGE, ['--selection-text']],
  ['kate', process.env.ANY2MCP_WINDOW_TRANSFER_IMAGE, ['--blank-document', 'file']],
  ['apostrophe', process.env.ANY2MCP_WINDOW_TRANSFER_IMAGE, ['--blank-document', 'file']],
  ['kwrite', process.env.ANY2MCP_WINDOW_BLANK_IMAGE, ['--blank-document', 'file']],
  ['xpad', process.env.ANY2MCP_WINDOW_BLANK_IMAGE, ['--blank-document', 'new']],
])
  test(
    'App Kit verifies repeated drafts and independent text exports in ' + editor,
    { skip: !targetImage, timeout: 300000 },
    async (t) => {
      const draft = (topic, owner) => ({
        input: { topic, owner },
        output: '事项 ' + topic + '\n负责人 ' + owner,
      })
      const { task, replay, clock } = await teach(
        t,
        '/usr/bin/' + editor,
        (compose) => ({
          name: 'draft_assignment',
          repeat: true,
          compose,
          training: [draft('复核库存', '林遥'), draft('整理培训材料', '陈星河')],
          heldOut: [draft('更新 B 组排班表', '柳青')],
        }),
        {
          image: targetImage,
          options,
          async validate(client, name) {
            const initial = await call(client, 'desktop_read', {})
            for (const owner of [42, '张三\n另一行']) {
              const invalid = await client.callTool({
                name,
                arguments: { topic: '拒绝写入', owner },
              })
              assert.equal(invalid.isError, true)
              assert.deepEqual(await call(client, 'desktop_read', {}), initial)
            }
          },
        },
      )
      if (editor === 'focuswriter')
        assert.ok(clock.path.length && clock.identifier && Number.isInteger(clock.line))
      else assert.equal(clock, undefined)
      assert.equal(task.plan.steps[0].kind, 'template')
      assert.ok(!task.channel.startsWith('line:'))
      const [first, second] = options.includes('--blank-document')
        ? [draft('排练编号 17', '苏晴'), draft('Update 9', 'Evan')]
        : [draft('木星项目', '楚禾'), draft('Review 22', 'Sam')]
      await replay(first, second)
      await replay(first)
    },
  )

const bluefish = process.env.ANY2MCP_BLUEFISH_IMAGE
test(
  'App Kit learns a passive Bluefish status result rather than the edited text',
  { skip: !bluefish, timeout: 300000 },
  async (t) => {
    const sample = (draft, output) => ({ input: { draft }, output })
    const { task, replay } = await teach(
      t,
      '/usr/bin/bluefish',
      () => ({
        name: 'draft_status',
        repeat: true,
        training: [
          sample('Meeting draft', 'Ln: 1, Col: 14, Char: 13, Blocks: 0'),
          sample('Standup\nCheck prototype', 'Ln: 2, Col: 16, Char: 23, Blocks: 0'),
        ],
        heldOut: [
          sample('Team review\nPick a date\nSend agenda', 'Ln: 3, Col: 12, Char: 35, Blocks: 0'),
        ],
      }),
      { image: bluefish },
    )
    assert.equal(task.channel, 'line:0')
    await replay(
      sample(
        'Planning notes\nReview timeline\nAssign owners\nClose report',
        'Ln: 4, Col: 13, Char: 57, Blocks: 0',
      ),
      sample('周会纪要\n确认排期\n跟进设计稿', 'Ln: 3, Col: 6, Char: 15, Blocks: 0'),
    )
  },
)

const forms = process.env.ANY2MCP_WINDOW_FORMS_IMAGE
test(
  'App Kit limits Gcolor3 to demonstrated integer RGB values and checks the hex readback',
  { skip: !forms, timeout: 300000 },
  async (t) => {
    function rgb(red, green, blue) {
      const values = [red, green, blue]
      const input = { red: String(red), green: String(green), blue: String(blue) }
      const output = '#' + values.map((n) => n.toString(16).padStart(2, '0')).join('')
      return { input, output }
    }
    const { task, replay } = await teach(
      t,
      '/usr/bin/gcolor3',
      (_field, _menu, controls) => ({
        name: 'rgb_to_hex',
        repeat: true,
        training: [rgb(18, 52, 86), rgb(101, 67, 33)].map((row) => ({
          ...row,
          steps: controls.map((tool, i) => ({ tool, value: Object.values(row.input)[i] })),
        })),
        heldOut: [rgb(7, 128, 153)],
      }),
      {
        image: forms,
        select: (control) => ['Red:', 'Green:', 'Blue:'].map((label) => control(label, 'range')),
        async validate(client, name) {
          const { inputSchema } = (await client.listTools()).tools.find((t) => t.name === name)
          for (const field of Object.values(inputSchema.properties)) {
            assert.match(field.description, /Integer string within 0 to 255/)
            const accepts = (value) =>
              field.allOf.every((rule) => new RegExp(rule.pattern, 'u').test(value))
            assert.equal(accepts('20.5'), false)
            assert.equal(accepts('20'), true)
          }
          const invalid = await client.callTool({
            name,
            arguments: { ...rgb(20, 33, 58).input, red: '20.5' },
          })
          assert.equal(invalid.isError, true)
        },
      },
    )
    assert.equal(task.channel, 'desktop_set_color_name')
    await replay(rgb(11, 222, 245), rgb(253, 0, 174), rgb(255, 255, 255), rgb(0, 0, 0))
    await replay(rgb(20, 33, 58))
  },
)

const table = process.env.ANY2MCP_WINDOW_TABLE_IMAGE
test(
  'App Kit learns RGB input and reads the hex cell in the Gpick Text parser dialog',
  { skip: !table, timeout: 300000 },
  async (t) => {
    const rgb = (red, green, blue, output) => ({ input: { red, green, blue }, output })
    const first = rgb('13', '82', '174', '#0D52AE')
    const second = rgb('209', '47', '130', '#D12F82')
    const { task, replay } = await teach(
      t,
      '/usr/bin/gpick',
      (field, _menu, [, add]) => ({
        name: 'rgb_to_hex',
        repeat: true,
        integerRange: { min: 0, max: 255 },
        training: [
          {
            ...rgb('18', '52', '86', '#123456'),
            steps: [{ tool: field, value: 'rgb(18,52,86)' }, add],
          },
          {
            ...rgb('34', '229', '137', '#22E589'),
            steps: [{ tool: field, value: 'rgb(34,229,137)' }, add],
          },
        ],
        heldOut: [rgb('255', '0', '163', '#FF00A3')],
      }),
      {
        image: table,
        openDialog: ['Tools', 'Text Parser...'],
        select(control, dialog) {
          assert.equal(dialog.title, 'Text parser')
          assert.deepEqual(dialog.columns, ['Color', 'Color', 'Name'])
          const css = dialog.checks.find((c) => c.label === 'CSS rgb()')
          assert.equal(css.checked, true)
          assert.ok(css.path.length)
          return [control(undefined, 'multiline', 'text'), control('Add', 'press')]
        },
        async validate(client, name) {
          const initial = await call(client, 'desktop_read', {})
          for (const input of [
            { ...first.input, red: '13.5' },
            { ...first.input, green: '082' },
            { ...first.input, blue: '256' },
            { ...first.input, red: '-1' },
            { ...first.input, green: 82 },
            { red: '13', green: '82' },
          ]) {
            assert.equal((await client.callTool({ name, arguments: input })).isError, true)
            assert.deepEqual(await call(client, 'desktop_read', {}), initial)
          }
        },
      },
    )
    assert.equal(task.channel, 'cell:1')
    assert.deepEqual(
      task.plan.steps.map((step) => step.kind),
      ['template', 'fixed'],
    )
    await replay(first, second)
    await replay(first)
  },
)
