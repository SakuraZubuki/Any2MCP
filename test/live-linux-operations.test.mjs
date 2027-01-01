import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { call } from '../dist/client.js'
import { createLive, withLive } from '../dist/live/index.js'
import { hash } from '../dist/live/local.js'
import { operate } from '../dist/live/cli.js'

const enabled = process.env.ANY2MCP_ATSPI_TEST === '1'
const linuxImage = process.env.ANY2MCP_ATSPI_IMAGE
const qtImage = process.env.ANY2MCP_ATSPI_QT_IMAGE
const formsImage = process.env.ANY2MCP_ATSPI_FORMS_IMAGE
const panelsImage = process.env.ANY2MCP_ATSPI_PANELS_IMAGE
const uri = 'live://session/export/txt'

async function temporary(t) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-linux-operations-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

// These grants must fail before resolving any executable, on any platform.
test('operation group approval cannot be implicit, mixed with other scopes or applied to a page', async (t) => {
  const root = await temporary(t)
  const digest = 'a'.repeat(64)
  const target = join(root, 'missing.app')
  const options = {
    out: join(root, 'service'),
    confirmOpen: true,
    discoverOperations: true,
    approveOperations: digest,
    confirmTrials: true,
    confirmEdit: true,
  }
  for (const change of [
    { discoverOperations: false },
    { approveOperations: undefined },
    { confirmTrials: false },
    { confirmEdit: false },
    { approveVisible: digest, allowTool: ['desktop_set_document'] },
    { discoverText: true },
    { discoverTask: join(root, 'missing.json') },
    { approveTask: digest },
  ])
    await assert.rejects(
      createLive('desktop', target, { ...options, ...change }),
      /DESKTOP_OPERATIONS_SCOPE/,
    )
  await assert.rejects(
    createLive('desktop', target, { ...options, approveOperations: 'incomplete' }),
    /DESKTOP_OPERATIONS_APPROVAL/,
  )
  await assert.rejects(createLive('explore', target, options), /DESKTOP_OPERATIONS_SCOPE/)
  assert.deepEqual(await readdir(root), [])
})

const base = { image: linuxImage, skip: !enabled || (process.platform !== 'linux' && !linuxImage) }
const pair = (left, right) => ({ left, right })
const rgb = (red, green, blue) => ({ red, green, blue })
// Recorded operations from the two independent clients. Replay verifies the
// application and tool contracts only. It does not re-score a model.
const kcalc = [
  ['desktop_add', pair('28', '47'), '75', 'two eight add four seven equals'],
  ['desktop_subtract', pair('106', '39'), '67', 'one zero six subtract three nine equals'],
  ['desktop_divide', pair('252', '12'), '21', 'two five two divide one two equals'],
]
const arithmetic = {
  cases: [
    ['desktop_divide', pair('132', '11'), '12'],
    kcalc[0].slice(0, 3),
    ['desktop_multiply', pair('17', '23'), '391'],
    ['desktop_subtract', pair('201', '87'), '114'],
    ['desktop_divide', pair('720', '8'), '90'],
  ],
  invalid: [pair('11', '3'), pair('7', '0'), pair('2+4', '3')],
}
for (const { app, kind, image, skip, labels, menu, cases, invalid } of [
  {
    ...base,
    app: 'galculator',
    kind: 'keypad',
    labels: [...'0123456789+-*/='],
    ...arithmetic,
  },
  {
    image: process.env.ANY2MCP_ATSPI_EDIT_IMAGE,
    skip: !enabled || !process.env.ANY2MCP_ATSPI_EDIT_IMAGE,
    app: 'gnome-calculator',
    kind: 'keypad',
    labels: [...'0123456789+−×÷='],
    ...arithmetic,
  },
  {
    image: panelsImage,
    skip: !enabled || !panelsImage,
    app: 'qalculate-gtk',
    kind: 'keypad',
    labels: [...'0123456789+−×∕='],
    invalid: arithmetic.invalid,
    cases: [...arithmetic.cases, ['desktop_subtract', pair('12', '34'), '−22']],
  },
  {
    image: qtImage,
    skip: !enabled || !qtImage,
    app: 'kcalc',
    kind: 'keypad',
    labels:
      'Zero One Two Three Four Five Six Seven Eight Nine Add Subtract Multiply Divide Equals'.split(
        ' ',
      ),
    ...arithmetic,
    cases: [...arithmetic.cases, ...kcalc.slice(1)],
  },
  {
    image: formsImage,
    skip: !enabled || !formsImage,
    app: 'gcolor3',
    kind: 'rgb',
    labels: ['Red:', 'Green:', 'Blue:'],
    cases: [
      ['desktop_rgb_to_hex', rgb('9', '125', '202'), '#097dca'],
      ['desktop_rgb_to_hex', rgb('41', '168', '123'), '#29a87b'],
    ],
    invalid: [rgb('256', '90', '8'), rgb('34', '62', '-1')],
  },
  {
    ...base,
    app: 'pluma',
    kind: 'editor',
    menu: ['Edit'],
    labels: [
      'Document',
      'Edit › Select All',
      'Edit › Change Case › All Upper Case',
      'Edit › Change Case › All Lower Case',
      'Edit › Change Case › Invert Case',
    ],
    cases: [
      ['desktop_uppercase', { value: 'Bistro 7\nCafé 南' }, 'BISTRO 7\nCAFÉ 南'],
      ['desktop_lowercase', { value: 'ÉTÉ 12\nGate 北' }, 'été 12\ngate 北'],
      ['desktop_invert_case', { value: 'SeA 9\nCafe 南' }, 'sEa 9\ncAFE 南'],
      ['desktop_uppercase', { value: 'station 23' }, 'STATION 23'],
    ],
    invalid: [{ value: 'a'.repeat(513) }],
  },
]) {
  test(
    'AT-SPI2 operation group for ' + app + ' needs no user examples',
    { skip, timeout: 480000 },
    async (t) => {
      if (image !== undefined) assert.match(image, /^sha256:[0-9a-f]{64}$/)
      const root = await temporary(t)
      const target = '/usr/bin/' + app
      const open = { linuxImage: image, confirmOpen: true }
      const preview = await createLive('desktop', target, {
        ...open,
        menu,
        ...(app === 'qalculate-gtk' ? { auto: true } : { discoverOperations: true }),
        out: join(root, 'preview'),
      })
      if (app === 'qalculate-gtk')
        assert.deepEqual(preview.discovery, { mode: 'operations', menus: [] })
      assert.deepEqual(preview.actions, ['desktop_read'])
      assert.equal(preview.edit, false)
      assert.equal(preview.identity.backend, 'atspi')
      assert.equal(preview.identity.image, image)
      const proposal = preview.operationProposal
      assert.ok(proposal, 'missing operation proposal for ' + app)
      assert.equal(proposal.kind, kind)
      assert.match(proposal.approval, /^[0-9a-f]{64}$/)
      assert.notEqual(proposal.approval, preview.identity.approval)
      const { controls } = proposal
      assert.deepEqual(controls.map((c) => c.title).sort(), [...labels].sort())
      assert.equal(new Set(controls.map((c) => c.name)).size, controls.length)
      assert.equal(
        proposal.finish,
        controls.find((c) => c.title === '=' || c.title === 'Equals')?.name,
      )
      for (const { name, title, reason } of controls) {
        assert.equal(preview.identity.candidates.find((c) => c.name === name)?.title, title)
        assert.ok(typeof reason === 'string' && reason.trim())
      }

      const grant = { ...open, confirmEdit: true }
      const out = join(root, 'service')
      const options = {
        ...grant,
        out,
        menu,
        discoverOperations: true,
        approveOperations: proposal.approval,
        confirmTrials: true,
      }
      await assert.rejects(
        createLive('desktop', target, { ...options, approveOperations: preview.identity.approval }),
        /DESKTOP_OPERATIONS_APPROVAL/,
      )
      await assert.rejects(readdir(out), { code: 'ENOENT' })
      const report = await createLive('desktop', target, options)
      if (app === 'gnome-calculator' || app === 'qalculate-gtk')
        assert.deepEqual(
          report.identity.operations.map((op) => op.channel),
          Array(4).fill('equation'),
        )
      const names = [...new Set(cases.map(([name]) => name))].sort()
      const published = ['desktop_read', ...names].sort()
      assert.deepEqual(report.identity.operationProposal, proposal)
      assert.deepEqual(report.actions.slice().sort(), published)
      await assert.rejects(withLive(out, report.pin, open, assert.fail), /LIVE_CONFIRM_EDIT/)
      if (image)
        await assert.rejects(
          withLive(out, report.pin, { ...grant, linuxImage: undefined }, assert.fail),
          /DESKTOP_IMAGE_GRANT/,
        )

      await withLive(out, report.pin, grant, async (client) => {
        const { tools } = await client.listTools()
        assert.deepEqual(tools.map((tool) => tool.name).sort(), published)
        for (const { name } of controls) await assert.rejects(call(client, name, {}), /not found/)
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
        await assert.rejects(client.readResource({ uri }))
        for (const [i, [name, args, text]] of cases.entries()) {
          const result = await call(client, name, args)
          assert.equal(result.applied, true)
          assert.equal(result.text, text)
          const state = await read()
          assert.equal(state.text, text)
          assert.deepEqual(state.document, {
            uri,
            bytes: Buffer.byteLength(text),
            sha256: hash(text),
          })
          if (!i) {
            // A rejected division (or field value) must not erase the previous
            // export, change the session or prevent invoking another operation.
            for (const bad of invalid) await assert.rejects(call(client, name, bad))
            assert.deepEqual(await read(), state)
          }
          const { contents } = await client.readResource({ uri })
          assert.equal(contents[0].mimeType, 'text/plain')
          assert.deepEqual(Buffer.from(contents[0].blob, 'base64'), Buffer.from(text, 'utf8'))
        }
      })
    },
  )
}

test(
  'KCalc replays the same three goals through individual keys',
  { skip: !enabled || !qtImage, timeout: 180000 },
  async (t) => {
    const root = await temporary(t)
    const app = '/usr/bin/kcalc'
    const open = { linuxImage: qtImage, confirmOpen: true }
    const preview = await createLive('desktop', app, {
      ...open,
      auto: true,
      out: join(root, 'view'),
    })
    const key = (word) => 'desktop_press_' + word
    const allowTool =
      'one zero add two three subtract four five multiply six seven divide eight nine equals'
        .split(' ')
        .map(key)
    assert.deepEqual(
      preview.operationProposal.controls.map((c) => c.name).sort(),
      [...allowTool].sort(),
    )
    const out = join(root, 'keys')
    const grant = { ...open, confirmEdit: true }
    const service = await createLive('desktop', app, {
      ...grant,
      out,
      confirmTrials: true,
      approveVisible: preview.identity.approval,
      allowTool,
    })
    assert.deepEqual(service.actions, ['desktop_read', ...allowTool])
    for (const [, , answer, sequence] of kcalc)
      await withLive(out, service.pin, grant, async (client) => {
        for (const word of sequence.split(' ')) await call(client, key(word), {})
        const { controls } = await call(client, 'desktop_read', {})
        assert.deepEqual(
          controls.filter((c) => c.kind === 'text').map((c) => c.value),
          [answer],
        )
      })
  },
)

const port = process.env.ANY2MCP_ATSPI_MODEL_PORT
test(
  'a local model chains generated keypad operations and hands verified results to an editor',
  {
    skip: base.skip || !port,
    timeout: 600000,
  },
  async (t) => {
    assert.match(port, /^[1-9]\d{0,4}$/)
    const root = await temporary(t)
    const app = '/usr/bin/galculator'
    const discovery = { linuxImage, confirmOpen: true, discoverOperations: true }
    const { operationProposal } = await createLive('desktop', app, {
      ...discovery,
      out: join(root, 'preview'),
    })
    assert.equal(operationProposal.kind, 'keypad')
    assert.deepEqual(
      operationProposal.controls.map((c) => c.title).sort(),
      [...'0123456789+-*/='].sort(),
    )
    const bundle = join(root, 'service')
    const { pin } = await createLive('desktop', app, {
      ...discovery,
      confirmEdit: true,
      confirmTrials: true,
      approveOperations: operationProposal.approval,
      out: bundle,
    })
    for (const [left, right, extra, product, expected] of [
      ['23', '17', '9', '391', '400'],
      ['16', '7', '5', '112', '117'],
    ]) {
      const out = join(root, 'client-' + expected)
      const result = await operate(bundle, {
        pin,
        linuxImage,
        confirmOpen: true,
        confirmEdit: true,
        endpoint: 'http://127.0.0.1:' + port,
        model: 'local-operator',
        maxSteps: '12',
        out,
        goal:
          '请在计算器中把 ' +
          left +
          ' 与 ' +
          right +
          ' 相乘，再把显示的结果加 ' +
          extra +
          '。告诉我最终显示的结果。',
      })
      const writes = result.steps.filter((s) => s.tool !== 'desktop_read')
      assert.deepEqual(
        writes.map((s) => s.tool),
        ['desktop_multiply', 'desktop_add'],
      )
      assert.deepEqual(Object.values(writes[0].input).sort(), [left, right].sort())
      assert.equal(writes[0].output.text, product)
      assert.deepEqual(Object.values(writes[1].input).sort(), [writes[0].output.text, extra].sort())
      assert.equal(writes[1].output.text, expected)
      assert.equal(JSON.parse(await readFile(join(out, 'desktop.json'), 'utf8')).text, expected)
      assert.equal(await readFile(join(out, 'desktop.txt'), 'utf8'), expected)
      assert.ok(result.answer.includes(expected))
    }

    const editor = '/usr/bin/mousepad'
    const menu = { ...discovery, menu: ['Edit'] }
    const preview = await createLive('desktop', editor, {
      ...menu,
      out: join(root, 'editor-preview'),
    })
    assert.equal(preview.operationProposal.kind, 'editor')
    assert.deepEqual(preview.operationProposal.controls.map((c) => c.title).sort(), [
      'Document',
      'Edit › Convert › Strip Trailing Spaces',
      'Edit › Duplicate Line / Selection',
      'Edit › Increase Indent',
      'Edit › Move › Line Down',
      'Edit › Move › Line Up',
    ])
    const other = join(root, 'editor')
    const verified = await createLive('desktop', editor, {
      ...menu,
      confirmEdit: true,
      confirmTrials: true,
      approveOperations: preview.operationProposal.approval,
      out: other,
    })
    for (const [action, word, left, right, expected] of [
      ['multiply', '乘以', '26', '13', '338'],
      ['divide', '除以', '135', '5', '27'],
    ]) {
      const out = join(root, 'pipe-' + action)
      const result = await operate(bundle, {
        pin,
        with: other,
        withPin: verified.pin,
        linuxImage,
        confirmOpen: true,
        confirmEdit: true,
        confirmShare: true,
        pipeResult: true,
        endpoint: 'http://127.0.0.1:' + port,
        model: 'local-operator',
        maxSteps: '2',
        out,
        goal: `先用第一个软件计算 ${left} ${word} ${right}，再把计算器返回的数字原样传入第二个编辑器，让它重复最后一行。只执行这两个操作。`,
      })
      assert.deepEqual(
        result.steps.map((s) => s.tool),
        ['first_desktop_' + action, 'second_desktop_duplicate_last_line'],
      )
      const [calculation, edit] = result.steps
      assert.deepEqual(calculation.input, { left, right })
      assert.equal(calculation.output.text, expected)
      assert.equal(await readFile(join(out, 'desktop.txt'), 'utf8'), expected)
      assert.equal(result.binding.handoffSha256, hash(expected))
      assert.deepEqual(edit.input, { value: expected })
      const text = expected + '\n' + expected
      assert.equal(edit.output.text, text)
      assert.equal(await readFile(join(out, 'other-desktop.txt'), 'utf8'), text)
      assert.equal(result.answer, text)
    }
  },
)
