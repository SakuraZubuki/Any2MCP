import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { operate } from '../dist/live/cli.js'
import { hash } from '../dist/live/local.js'
import { call } from '../dist/client.js'
import { createLive, withLive } from '../dist/live/index.js'

const linuxImage = process.env.ANY2MCP_ATSPI_IMAGE
const linux = {
  skip:
    process.env.ANY2MCP_ATSPI_TEST !== '1' ||
    (process.platform !== 'linux' && linuxImage === undefined),
  timeout: 240000,
}

const upper = 'Edit › Change Case › All Upper Case'
const lower = 'Edit › Change Case › All Lower Case'
const titleCase = 'Edit › Change Case › Title Case'
const select = 'Edit › Select All'
const strip = 'Edit › Convert › Strip Trailing Spaces'
const duplicate = 'Edit › Duplicate Line / Selection'
const duplicateFirst = 'Edit › Commands › Duplicate Line or Selection'
const moveDown = 'Edit › Commands › Move Line(s) Down'
const indent = 'Edit › Format › Increase Indent'
const toggle = 'Edit › Format › Toggle Case of Selection'

async function discovery(root, target, approved) {
  const open = { confirmOpen: true, linuxImage, menu: ['Edit'] }
  const preview = await createLive('desktop', target, { ...open, out: join(root, 'preview') })
  assert.deepEqual(preview.actions, ['desktop_read'])
  function find(title) {
    const matches = preview.identity.candidates.filter((c) => c.title === title)
    assert.equal(matches.length, 1, title)
    return matches[0].name
  }
  const grant = { ...open, confirmEdit: true }
  const out = join(root, 'service')
  const options = {
    ...grant,
    out,
    discoverText: true,
    approveVisible: preview.identity.approval,
    allowTool: approved.map(find),
    confirmTrials: true,
  }
  return { find, open, grant, out, options }
}

for (const { target, approved, plans, cases } of [
  {
    target: '/usr/bin/pluma',
    approved: [upper, lower, 'Document', select, titleCase],
    plans: {
      desktop_uppercase: ['Document', select, upper],
      desktop_lowercase: ['Document', select, lower],
    },
    cases: [
      ['desktop_uppercase', 'Bistro 7\nCafé 南', 'BISTRO 7\nCAFÉ 南'],
      ['desktop_lowercase', 'NORTH 🐧\nGate A', 'north 🐧\ngate a'],
      ['desktop_uppercase', '船票\nPier 38', '船票\nPIER 38'],
      ['desktop_lowercase', 'harbor 9\ncafé', 'harbor 9\ncafé'],
    ],
  },
  {
    target: '/usr/bin/mousepad',
    approved: [strip, duplicate, 'Document'],
    plans: {
      desktop_strip_trailing_spaces: ['Document', strip],
      desktop_duplicate_last_line: ['Document', duplicate],
    },
    cases: [
      ['desktop_strip_trailing_spaces', '  备注  \nCafé\t ', '  备注\nCafé'],
      ['desktop_duplicate_last_line', 'Pier 6\n船票 🐧', 'Pier 6\n船票 🐧\n船票 🐧'],
      ['desktop_strip_trailing_spaces', 'Stock  \n  A 9  ', 'Stock\n  A 9'],
    ],
  },
  {
    target: '/usr/bin/geany',
    approved: [toggle, moveDown, 'Document', duplicateFirst, select, indent],
    plans: {
      desktop_duplicate_first_line: ['Document', duplicateFirst],
      desktop_move_first_line_down: ['Document', moveDown],
      desktop_indent_first_line: ['Document', indent],
      desktop_toggle_case: ['Document', select, toggle],
    },
    cases: [
      ['desktop_toggle_case', 'harbor 9\ncafé', 'HARBOR 9\nCAFÉ'],
      ['desktop_duplicate_first_line', '北岸\nGate 3\n🌱', '北岸\n北岸\nGate 3\n🌱'],
      ['desktop_move_first_line_down', '青岛\nQuai 7\nPort', 'Quai 7\n青岛\nPort'],
      ['desktop_toggle_case', 'Bay 6\nCafé\n船票', 'bay 6\ncafé\n船票'],
      ['desktop_indent_first_line', 'Pier 8\n  南岸\nFin', '\tPier 8\n  南岸\nFin'],
      ['desktop_toggle_case', 'MAY\nWEST 24', 'may\nwest 24'],
    ],
  },
]) {
  test(
    'AT-SPI2 discovers text operations from unordered approvals in ' + target,
    linux,
    async (t) => {
      if (linuxImage !== undefined) assert.match(linuxImage, /^sha256:[a-f0-9]{64}$/)
      const root = await mkdtemp(join(tmpdir(), 'any2mcp-linux-discovery-'))
      t.after(() => rm(root, { recursive: true, force: true }))
      const { find, open, grant, out, options } = await discovery(root, target, approved)
      for (const missing of [
        { approveVisible: undefined },
        { allowTool: [] },
        { menu: [] },
        { confirmTrials: false },
        { confirmEdit: false },
      ])
        await assert.rejects(
          createLive('desktop', target, { ...options, ...missing }),
          /DESKTOP_(SCOPE|TEXT_SCOPE|TRIAL_SCOPE)/,
        )

      const { identity, pin, actions } = await createLive('desktop', target, options)
      const names = Object.keys(plans).sort()
      const published = ['desktop_read', ...names].sort()
      assert.deepEqual(actions.slice().sort(), published)
      assert.deepEqual(identity.textOperations.map((op) => op.name).sort(), names)
      const uri = 'live://session/export/txt'
      const { attempts } = identity.discovery
      for (const attempt of attempts)
        assert.ok(attempt.tools.every((tool) => options.allowTool.includes(tool)))
      if (approved.includes(titleCase)) {
        const rejected = attempts.find(
          (a) => a.tools.at(-1) === find(titleCase) && a.tools.length === 3,
        )
        assert.equal(rejected.outcome, 'unverified')
        assert.equal(rejected.trials.length, 1)
      }
      if (approved.includes(toggle)) {
        // The unselected command edits only the word at the caret.
        const partial = attempts.find((a) => a.outcome === 'word_case')
        assert.deepEqual(partial.tools, ['Document', toggle].map(find))
        assert.equal(partial.trials.length, 2)
      }
      for (const op of identity.textOperations) {
        const verified = attempts.find((a) => 'desktop_' + a.outcome === op.name)
        const caseTool = ['desktop_uppercase', 'desktop_lowercase', 'desktop_toggle_case'].includes(
          op.name,
        )
        assert.equal(verified.trials.length, caseTool ? 4 : 2)
        if (caseTool) {
          const inputs = verified.trials.map((trial) => trial.sample)
          assert.ok(inputs.some((s) => s === s.toLowerCase() && s !== s.toUpperCase()))
          assert.ok(inputs.some((s) => s === s.toUpperCase() && s !== s.toLowerCase()))
        }
        if (op.name === 'desktop_move_first_line_down') {
          // With two lines, moving the last one up would look identical.
          const three = verified.trials.find((trial) => trial.sample.split('\n').length === 3)
          const [a, b, c] = three.sample.split('\n')
          assert.equal(three.observed, [b, a, c].join('\n'))
        }
        assert.equal(op.resource, uri)
        assert.deepEqual(
          op.plan.map((step) => step.tool),
          plans[op.name].map(find),
        )
      }

      await assert.rejects(withLive(out, pin, open, assert.fail), /LIVE_CONFIRM_EDIT/)
      await withLive(out, pin, grant, async (client) => {
        const { tools } = await client.listTools()
        assert.deepEqual(tools.map((tool) => tool.name).sort(), published)
        for (const title of approved)
          await assert.rejects(
            call(client, find(title), title === 'Document' ? { value: 'denied' } : {}),
            /not found/,
          )
        const read = () => call(client, 'desktop_read', {})
        const initial = await read()
        assert.equal(initial.text, '')
        assert.deepEqual(
          initial.controls
            .map((c) => c.tool)
            .filter(Boolean)
            .sort(),
          names,
        )
        for (const [name, value, expected] of cases) {
          const result = await call(client, name, { value })
          assert.equal(result.text, expected)
          const current = await read()
          assert.equal(current.text, expected)
          assert.equal(current.document.uri, uri)
          const { contents } = await client.readResource({ uri })
          assert.equal(contents[0].mimeType, 'text/plain')
          assert.deepEqual(Buffer.from(contents[0].blob, 'base64'), Buffer.from(expected, 'utf8'))
        }
      })
    },
  )
}

const port = process.env.ANY2MCP_ATSPI_MODEL_PORT
test(
  'a local model selects two discovered editor actions without copying the payload',
  { skip: linux.skip || !port, timeout: 360000 },
  async (t) => {
    assert.match(port, /^[1-9]\d{0,4}$/)
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-desktop-pipe-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    async function generate(app, commands) {
      const { options, grant } = await discovery(join(root, app), '/usr/bin/' + app, [
        'Document',
        ...commands,
      ])
      const { pin } = await createLive('desktop', '/usr/bin/' + app, options)
      return { out: options.out, pin, grant }
    }
    const a = await generate('geany', [duplicateFirst, moveDown])
    const b = await generate('mousepad', [duplicate, strip])
    for (const [action, input, mid, expected, first, second] of [
      [
        '把首行向下移动一行，接着让第二个编辑器将末行复制一次',
        'Moss\nSky\nBay 3',
        'Sky\nMoss\nBay 3',
        'Sky\nMoss\nBay 3\nBay 3',
        'move_first_line_down',
        'duplicate_last_line',
      ],
      [
        '复制首行，接着让第二个编辑器删除每行末尾的空格',
        '树  \nDeck 8  ',
        '树  \n树  \nDeck 8  ',
        '树\n树\nDeck 8',
        'duplicate_first_line',
        'strip_trailing_spaces',
      ],
    ]) {
      const out = join(root, first)
      const result = await operate(a.out, {
        ...a.grant,
        pin: a.pin,
        with: b.out,
        withPin: b.pin,
        confirmShare: true,
        pipeText: input,
        model: 'local-operator',
        endpoint: 'http://127.0.0.1:' + port,
        maxSteps: '2',
        goal: '请在第一个编辑器中' + action + '。',
        out,
      })
      assert.deepEqual(
        result.steps.map((s) => [s.tool, s.input.value]),
        [
          ['first_desktop_' + first, input],
          ['second_desktop_' + second, mid],
        ],
      )
      assert.deepEqual(result.binding, { inputSha256: hash(input), handoffSha256: hash(mid) })
      assert.equal(await readFile(join(out, 'desktop.txt'), 'utf8'), mid)
      assert.equal(await readFile(join(out, 'other-desktop.txt'), 'utf8'), expected)
      assert.equal(result.answer, expected)
    }
  },
)
