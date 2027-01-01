import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { simulateDesktopGoals } from './live-model-peer.mjs'
import test from 'node:test'
import { call } from '../dist/client.js'
import { createLive, reviewDesktop, withLive } from '../dist/live/index.js'
import { manifest, seal } from '../dist/live/manifest.js'
import { VERSION } from '../dist/version.js'

const linuxImage = process.env.ANY2MCP_ATSPI_IMAGE
const linux = {
  skip:
    process.env.ANY2MCP_ATSPI_TEST !== '1' ||
    (process.platform !== 'linux' && linuxImage === undefined),
  timeout: 240000,
}
const duplicate = 'desktop_duplicate_last_line'
const strip = 'desktop_strip_trailing_spaces'
const uri = 'live://session/export/txt'

async function snapshot(dir) {
  const files = (await readdir(dir)).sort()
  return Promise.all(files.map(async (name) => [name, await readFile(join(dir, name))]))
}

test('an image-backed review requires an explicit image before examining any application', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-review-grant-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const digest = 'a'.repeat(64)
  const file = '/usr/bin/example'
  // Deliberately omit the window evidence. Even an explicitly granted
  // replacement must stop at proof validation, before process inspection.
  const old = manifest.parse({
    version: 1,
    engine: VERSION,
    edit: true,
    visible: false,
    source: {
      type: 'desktop',
      file,
      digest,
      controls: [],
      image: 'sha256:' + digest,
      linux: {
        name: 'Example',
        launcher: '/usr/share/applications/example.desktop',
        launcherDigest: digest,
        executableDigest: digest,
      },
      selected: ['desktop_set_document', 'desktop_menu_edit_duplicate'],
      trials: true,
      approval: digest,
      menus: ['Edit'],
      learnText: true,
    },
    identity: {},
    actions: [{ name: 'desktop_read', mutates: false, description: 'Read', inputSchema: {} }],
  })
  await writeFile(join(root, 'live.json'), JSON.stringify(old))
  const options = { confirmOpen: true, pin: seal(old) }
  await assert.rejects(reviewDesktop(root, file, options), /DESKTOP_IMAGE_GRANT/)
  await assert.rejects(
    reviewDesktop(root, file, { ...options, linuxImage: 'sha256:' + 'b'.repeat(64) }),
    /DESKTOP_REVIEW_PROOF/,
  )
})

test(
  'review narrows a Mousepad service and cannot restore skipped operations',
  linux,
  async (t) => {
    if (linuxImage !== undefined) assert.match(linuxImage, /^sha256:[a-f0-9]{64}$/)
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-linux-review-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const target = '/usr/bin/mousepad'
    const open = { confirmOpen: true, linuxImage }
    const grant = { ...open, confirmEdit: true }
    const menu = ['Edit']
    const view = await createLive('desktop', target, { ...open, menu, out: join(root, 'view') })
    const find = (title) => view.identity.candidates.find((c) => c.title === title)?.name
    const path = ['Document', 'Edit › Duplicate Line / Selection'].map(find)
    const extra = find('Edit › Select All')
    const original = join(root, 'original')
    const old = await createLive('desktop', target, {
      ...grant,
      menu,
      discoverText: true,
      approveVisible: view.identity.approval,
      allowTool: [
        find('Edit › Convert › Strip Trailing Spaces'),
        ...path,
        ...(extra ? [extra] : []),
      ],
      confirmTrials: true,
      out: original,
    })
    assert.deepEqual(old.actions.slice().sort(), [duplicate, 'desktop_read', strip])
    if (extra) assert.ok(old.identity.discovery.attempts.some((a) => a.tools.includes(extra)))
    const before = await snapshot(original)
    const inspect = { ...open, pin: old.pin }
    await assert.rejects(reviewDesktop(original, target, { ...inspect, confirmOpen: false }))
    await assert.rejects(reviewDesktop(original, target, { ...inspect, pin: '0'.repeat(64) }))
    const preview = await reviewDesktop(original, target, inspect)
    assert.equal(preview.service, null)
    assert.notEqual(preview.approval, view.identity.approval)
    assert.deepEqual(preview.available.slice().sort(), [duplicate, strip])
    assert.deepEqual(preview.removed, [])
    if (extra) assert.ok(preview.plans.every((plan) => !plan.tools.includes(extra)))
    assert.match(preview.approval, /^[a-f0-9]{64}$/)
    assert.deepEqual(await snapshot(original), before)

    const narrow = await reviewDesktop(original, target, { ...inspect, only: [duplicate] })
    assert.notEqual(narrow.approval, preview.approval)
    const out = join(root, 'reviewed')
    const options = {
      ...grant,
      pin: old.pin,
      confirmTrials: true,
      approveVisible: preview.approval,
      only: [duplicate],
      out,
    }
    for (const invalid of [
      { confirmEdit: false },
      { confirmTrials: false },
      { approveVisible: undefined },
      { approveVisible: '0'.repeat(64) },
      { only: [] },
      { only: undefined, approveVisible: narrow.approval },
      { only: [duplicate, extra ?? path[1]] },
    ]) {
      await assert.rejects(reviewDesktop(original, target, { ...options, ...invalid }))
      await assert.rejects(readdir(out), { code: 'ENOENT' })
    }
    const report = await reviewDesktop(original, target, options)
    assert.deepEqual(report.unchanged, [duplicate])
    assert.deepEqual(report.skipped, [strip])
    assert.deepEqual(report.changed, [])
    assert.deepEqual(report.removed, [])
    const { pin, identity, actions } = report.service
    assert.notEqual(pin, old.pin)
    assert.deepEqual(actions, ['desktop_read', duplicate])
    assert.deepEqual(
      identity.textOperations.map((op) => op.name),
      [duplicate],
    )
    assert.deepEqual(
      identity.discovery.attempts.map((a) => a.tools),
      [path],
    )
    const { source } = JSON.parse(await readFile(join(out, 'live.json'), 'utf8'))
    assert.equal(source.retainedFrom, old.pin)
    assert.deepEqual(source.selected.slice().sort(), path.slice().sort())

    const read = async (client) => {
      const state = await call(client, 'desktop_read', {})
      assert.deepEqual(state.controls.map((c) => c.tool).filter(Boolean), [duplicate])
      return state
    }
    await withLive(out, pin, grant, async (client) => {
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((t) => t.name).sort(), [duplicate, 'desktop_read'])
      await assert.rejects(call(client, strip, { value: 'denied  ' }), /not found/)
      assert.equal((await read(client)).text, '')
      for (const [value, expected] of [
        ['订单 4\nCafé', '订单 4\nCafé\nCafé'],
        ['May\nGate 2\n南岸 🐧', 'May\nGate 2\n南岸 🐧\n南岸 🐧'],
      ]) {
        assert.equal((await call(client, duplicate, { value })).text, expected)
        const state = await read(client)
        assert.equal(state.text, expected)
        assert.equal(state.document.uri, uri)
        const { contents } = await client.readResource({ uri })
        assert.deepEqual(Buffer.from(contents[0].blob, 'base64'), Buffer.from(expected, 'utf8'))
      }
    })
    await withLive(out, pin, grant, async (client) => {
      assert.equal((await read(client)).text, '')
      await assert.rejects(client.readResource({ uri }), /DESKTOP_TEXT_MISSING/)
    })

    const next = await reviewDesktop(out, target, { ...open, pin })
    assert.equal(next.service, null)
    assert.notEqual(next.approval, preview.approval)
    assert.deepEqual(next.available, [duplicate])
    const again = { ...options, pin, approveVisible: next.approval, out: join(root, 'again') }
    await assert.rejects(reviewDesktop(out, target, { ...again, approveVisible: preview.approval }))
    await assert.rejects(reviewDesktop(out, target, { ...again, only: [strip] }))
    const repeated = await reviewDesktop(out, target, again)
    assert.deepEqual(repeated.unchanged, [duplicate])
    assert.deepEqual(repeated.skipped, [])
    assert.deepEqual(repeated.service.actions, actions)
    assert.deepEqual(await snapshot(original), before)
  },
)

const formsImage = process.env.ANY2MCP_ATSPI_FORMS_IMAGE
const previousImage = process.env.ANY2MCP_ATSPI_EARLY_IMAGE ?? formsImage
test(
  'Gucharmap review retains only Font Size and hides skipped settings on every connection',
  { skip: process.env.ANY2MCP_ATSPI_TEST !== '1' || !formsImage, timeout: 240000 },
  async (t) => {
    assert.match(formsImage, /^sha256:[a-f0-9]{64}$/)
    assert.match(previousImage, /^sha256:[a-f0-9]{64}$/)
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-settings-review-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const target = '/usr/bin/gucharmap'
    const original = join(root, 'original')
    const out = join(root, 'reviewed')
    const open = { confirmOpen: true, linuxImage: formsImage }
    const grant = { ...open, confirmEdit: true }
    const previous = { ...open, linuxImage: previousImage }
    const size = 'desktop_set_font_size'
    const skipped = ['desktop_set_bold', 'desktop_set_italic']
    const view = await createLive('desktop', target, {
      ...previous,
      auto: true,
      out: join(root, 'view'),
    })
    const { approval, controls } = view.settingsProposal
    const font = controls.find((c) => c.tool === size)
    const old = await createLive('desktop', target, {
      ...previous,
      confirmEdit: true,
      discoverSettings: true,
      approveSettings: approval,
      confirmTrials: true,
      out: original,
    })
    assert.deepEqual(old.actions.slice().sort(), ['desktop_read', size, ...skipped].sort())
    const before = await snapshot(original)
    const review = (options) =>
      reviewDesktop(original, target, { ...open, pin: old.pin, ...options })
    const only = [size]
    const preview = await review({ only })
    assert.equal(preview.phase, 'preview')
    assert.equal(preview.service, null)
    assert.equal(preview.previousPin, old.pin)
    assert.equal(preview.previousEngine, VERSION)
    assert.equal(preview.sourceChanged, previousImage !== formsImage)
    assert.deepEqual(preview.available.slice().sort(), [size, ...skipped].sort())
    assert.deepEqual(preview.skipped.slice().sort(), skipped)
    assert.match(preview.approval, /^[a-f0-9]{64}$/)
    const approved = {
      out,
      only,
      approveVisible: preview.approval,
      confirmEdit: true,
      confirmTrials: true,
    }
    for (const [change, error] of [
      [{ confirmEdit: false }, /LIVE_CONFIRM_EDIT/],
      [{ confirmTrials: false }, /LIVE_CONFIRM_TRIALS/],
      [{ approveVisible: undefined }, /LIVE_CONFIRM_TRIALS/],
      [{ approveVisible: view.identity.approval }, /DESKTOP_APPROVAL/],
      [{ approveVisible: approval }, /DESKTOP_APPROVAL/],
      [{ only: undefined }, /DESKTOP_APPROVAL/],
    ]) {
      await assert.rejects(review({ ...approved, ...change }), error)
      await assert.rejects(readdir(out), { code: 'ENOENT' })
    }

    const report = await review(approved)
    assert.deepEqual(report.unchanged, only)
    assert.deepEqual(report.skipped.slice().sort(), skipped)
    assert.deepEqual(report.changed, [])
    assert.deepEqual(report.removed, [])
    const { pin, actions, identity } = report.service
    assert.notEqual(pin, old.pin)
    assert.deepEqual(actions, ['desktop_read', size])
    assert.deepEqual(identity.settingsProposal.controls, [font])
    assert.equal(identity.settingsEvidence.repeats, 2)
    const [trial] = identity.settingsEvidence.trials
    assert.equal(identity.settingsEvidence.trials.length, 1)
    assert.equal(trial.tool, size)
    assert.deepEqual(trial.samples, font.samples)
    assert.equal(trial.states[0], identity.initial)
    assert.equal(trial.states.at(-1), identity.initial)
    assert.equal(new Set(trial.states).size, 3)
    assert.equal(identity.image, formsImage)
    if (previousImage === formsImage)
      assert.deepEqual(
        trial,
        old.identity.settingsEvidence.trials.find((t) => t.tool === size),
      )
    assert.deepEqual(await snapshot(original), before)
    const { source } = JSON.parse(await readFile(join(out, 'live.json'), 'utf8'))
    assert.equal(source.retainedFrom, old.pin)
    assert.deepEqual(source.selected, [font.name])
    await assert.rejects(withLive(out, pin, open, assert.fail), /LIVE_CONFIRM_EDIT/)
    for (const value of [34, 27]) {
      await withLive(out, pin, grant, async (client) => {
        const { tools } = await client.listTools()
        assert.deepEqual(tools.map((tool) => tool.name).sort(), actions)
        function check(state, expected) {
          assert.equal(state.text, '')
          assert.deepEqual(
            state.controls.map((c) => c.tool),
            only,
          )
          assert.equal(state.controls[0].label, 'Font Size')
          assert.equal(Number(state.controls[0].value), expected)
          assert.doesNotMatch(JSON.stringify(state), /bold|italic/i)
        }
        check(await call(client, 'desktop_read', {}), font.initial)
        for (const tool of skipped)
          await assert.rejects(call(client, tool, { value: true }), /not found/)
        const result = await call(client, size, { value })
        assert.equal(result.applied, true)
        check(result, value)
        check(await call(client, 'desktop_read', {}), value)
      })
    }
    await assert.rejects(
      reviewDesktop(out, target, { ...open, pin, only: skipped }),
      /DESKTOP_REVIEW_SCOPE/,
    )
  },
)

// Only the planner is simulated. Resolve the actual menu and command labels
// presented by the old image, and disconnect before any calibration or review.
async function plumaPreview(t, target, out) {
  const suggest = ['把整篇文档的英文字母转为大写', '把整篇文档的英文字母转为小写']
  const titles = ['All Upper Case', 'All Lower Case'].map((s) => 'Edit › Change Case › ' + s)
  const expected = titles.map((title) => ['Document', 'Edit › Select All', title])
  const model = await simulateDesktopGoals(t, { goals: suggest, expected, kind: 'effect' })
  try {
    const view = await createLive('desktop', target, {
      linuxImage,
      out,
      confirmOpen: true,
      suggest,
      endpoint: model.endpoint,
      model: 'local-operator',
    })
    assert.equal(view.edit, false)
    assert.deepEqual(view.actions, ['desktop_read'])
    const { plans } = view.suggestions
    const label = (tool) => view.identity.candidates.find((c) => c.name === tool)?.title
    assert.deepEqual(
      plans.map((p) => p.tools.map(label)),
      expected,
    )
    return view.suggestions
  } finally {
    model.close()
  }
}

const upgradeImage = process.env.ANY2MCP_ATSPI_UPGRADE_IMAGE
test(
  'Pluma upgrade narrows two suggested case operations and verifies independent readback',
  { skip: linux.skip || !linuxImage || !upgradeImage, timeout: 480000 },
  async (t) => {
    for (const id of [linuxImage, upgradeImage]) assert.match(id, /^sha256:[a-f0-9]{64}$/)
    assert.notEqual(linuxImage, upgradeImage)
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-pluma-upgrade-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const target = '/usr/bin/pluma'
    const view = join(root, 'view')
    const original = join(root, 'original')
    const out = join(root, 'renewed')
    const { plans, approval } = await plumaPreview(t, target, view)
    const [upper, lower] = plans.map((plan) => plan.name)
    const old = await createLive('desktop', target, {
      linuxImage,
      confirmOpen: true,
      confirmEdit: true,
      confirmTrials: true,
      applySuggestions: join(view, 'report.json'),
      approveSuggestions: approval,
      out: original,
    })
    assert.deepEqual(old.actions, ['desktop_read', upper, lower])
    await rm(view, { recursive: true })
    const before = await snapshot(original)
    const upgrade = { confirmOpen: true, linuxImage: upgradeImage }
    const review = (options) =>
      reviewDesktop(original, target, { ...upgrade, pin: old.pin, ...options })
    await assert.rejects(review({ pin: '0'.repeat(64) }), /LIVE_PIN/)
    // Even on Linux a failed assertion must not launch the host's editor.
    await assert.rejects(
      reviewDesktop(original, root, { confirmOpen: true, pin: old.pin }),
      /DESKTOP_IMAGE_GRANT/,
    )
    const all = await review({})
    assert.equal(all.phase, 'preview')
    assert.equal(all.service, null)
    assert.equal(all.previousPin, old.pin)
    assert.equal(all.sourceChanged, true)
    assert.deepEqual(all.available, [upper, lower])
    assert.deepEqual(
      all.plans.map((p) => p.tools),
      plans.map((p) => p.tools),
    )
    assert.deepEqual(all.removed, [])
    assert.deepEqual(all.changed, [])
    assert.deepEqual(all.unchanged, [])
    assert.deepEqual(all.relocated, [])

    // Retain the second plan only. Its shared field and selection command
    // must stay available to that plan, without authorizing the first one.
    const only = [lower]
    const narrow = await review({ only })
    assert.equal(narrow.service, null)
    assert.deepEqual(narrow.skipped, [upper])
    assert.notEqual(narrow.approval, all.approval)
    assert.notEqual(narrow.approval, approval)
    assert.deepEqual(await readdir(root), ['original'])
    assert.deepEqual(await snapshot(original), before)
    const approved = {
      out,
      confirmEdit: true,
      confirmTrials: true,
      approveVisible: narrow.approval,
    }
    await assert.rejects(review(approved), /DESKTOP_APPROVAL/)
    await assert.rejects(review({ ...approved, only: [upper] }), /DESKTOP_APPROVAL/)
    await assert.rejects(
      review({ ...approved, only, approveVisible: approval }),
      /DESKTOP_APPROVAL/,
    )
    await assert.rejects(readdir(out), { code: 'ENOENT' })
    const report = await review({ ...approved, only })
    assert.deepEqual(report.unchanged, [lower])
    assert.deepEqual(report.skipped, [upper])
    assert.deepEqual(report.changed, [])
    assert.deepEqual(report.removed, [])
    const { pin, actions, identity } = report.service
    assert.notEqual(pin, old.pin)
    assert.equal(identity.image, upgradeImage)
    assert.deepEqual(actions, ['desktop_read', lower])
    assert.deepEqual(identity.suggestions.plans, [plans[1]])
    assert.equal(identity.batch.length, 1)
    const { source } = JSON.parse(await readFile(join(out, 'live.json'), 'utf8'))
    assert.equal(source.retainedFrom, old.pin)
    assert.deepEqual(source.selected, plans[1].tools)
    assert.deepEqual(await snapshot(original), before)
    // The renewed service must work even with the entire old fixture gone.
    await rm(original, { recursive: true })
    const grant = { ...upgrade, confirmEdit: true }
    await assert.rejects(withLive(out, old.pin, grant, assert.fail), /LIVE_PIN/)
    await assert.rejects(
      withLive(out, pin, { ...grant, linuxImage }, assert.fail),
      /DESKTOP_IMAGE_GRANT/,
    )
    await withLive(out, pin, grant, async (client) => {
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((tool) => tool.name).sort(), [...actions].sort())
      await assert.rejects(call(client, upper, { value: 'blocked' }), /not found/)
      assert.equal((await call(client, 'desktop_read', {})).text, '')
      for (const [value, expected] of [
        ['Blue HARBOR 秋', 'blue harbor 秋'],
        ['SPRING 7\nNorth 岸', 'spring 7\nnorth 岸'],
      ]) {
        const result = await call(client, lower, { value })
        const read = await call(client, 'desktop_read', {})
        assert.equal(result.text, expected)
        assert.equal(read.text, expected)
        assert.deepEqual(read.document, result.document)
        assert.deepEqual(read.document, {
          uri,
          bytes: Buffer.byteLength(expected),
          sha256: createHash('sha256').update(expected).digest('hex'),
        })
        const { contents } = await client.readResource({ uri })
        assert.equal(contents.length, 1)
        assert.deepEqual(Buffer.from(contents[0].blob, 'base64'), Buffer.from(expected))
      }
    })
    await assert.rejects(
      reviewDesktop(out, target, { ...upgrade, pin, only: [upper] }),
      /DESKTOP_REVIEW_SCOPE/,
    )
  },
)

test(
  'Mousepad upgrade requires explicit approval and retesting of a renamed menu item',
  { skip: linux.skip || !linuxImage || !upgradeImage, timeout: 360000 },
  async (t) => {
    for (const id of [linuxImage, upgradeImage]) assert.match(id, /^sha256:[a-f0-9]{64}$/)
    assert.notEqual(linuxImage, upgradeImage)
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-linux-upgrade-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const target = '/usr/bin/mousepad'
    const move = 'desktop_move_last_line_up'
    const open = { confirmOpen: true, linuxImage, menu: ['Edit'] }
    const view = await createLive('desktop', target, { ...open, out: join(root, 'view') })
    const oldTitle = 'Edit › Move › Line Up'
    const allowTool = [oldTitle, 'Document', 'Edit › Duplicate Line / Selection'].map(
      (title) => view.identity.candidates.find((c) => c.title === title).name,
    )
    const original = join(root, 'original')
    const old = await createLive('desktop', target, {
      ...open,
      out: original,
      discoverText: true,
      confirmEdit: true,
      confirmTrials: true,
      approveVisible: view.identity.approval,
      allowTool,
    })
    const expectedTools = [duplicate, move, 'desktop_read']
    assert.deepEqual(old.actions.slice().sort(), expectedTools)
    const before = await snapshot(original)
    const upgrade = { confirmOpen: true, linuxImage: upgradeImage }
    const review = (options) =>
      reviewDesktop(original, target, { ...upgrade, pin: old.pin, ...options })
    const publish = (out, approval, options) =>
      review({ out, approveVisible: approval, confirmEdit: true, confirmTrials: true, ...options })

    const initial = await review({})
    assert.equal(initial.service, null)
    assert.equal(initial.sourceChanged, true)
    assert.deepEqual(initial.available, [duplicate])
    assert.deepEqual(initial.removed, [move])
    assert.deepEqual(initial.rebound, [])
    const alternative = initial.alternatives.find((entry) => entry.name === move)
    assert.equal(alternative.previous, oldTitle)
    const up = 'desktop_menu_edit_move_one_line_up'
    const down = 'desktop_menu_edit_move_one_line_down'
    assert.equal(
      alternative.candidates.find((c) => c.name === up).title,
      'Edit › Move › One Line Up',
    )
    assert.ok(alternative.candidates.some((c) => c.name === down))
    const limited = await publish(join(root, 'default'), initial.approval)
    assert.deepEqual(limited.unchanged, [duplicate])
    assert.deepEqual(limited.service.actions, ['desktop_read', duplicate])

    const rebind = [move + '=' + up]
    const mapped = await review({ rebind })
    assert.equal(mapped.service, null)
    assert.notEqual(mapped.approval, initial.approval)
    assert.deepEqual(mapped.available.slice().sort(), [duplicate, move])
    assert.deepEqual(mapped.rebound, [move])
    assert.deepEqual(mapped.removed, [])
    const out = join(root, 'restored')
    await assert.rejects(review({ rebind: [...rebind, ...rebind] }), /DESKTOP_REVIEW_BINDING/)
    await assert.rejects(publish(out, initial.approval, { rebind }), /DESKTOP_APPROVAL/)

    // A different leaf in the same menu is a valid candidate, but not the same operation.
    const wrong = { rebind: [move + '=' + down], only: [move] }
    const other = await review(wrong)
    assert.notEqual(other.approval, mapped.approval)
    await assert.rejects(publish(out, mapped.approval, wrong), /DESKTOP_APPROVAL/)
    const failed = await publish(out, other.approval, wrong)
    assert.deepEqual(
      failed.changed.map((c) => c.name),
      [move],
    )
    assert.equal(failed.service, null)
    await assert.rejects(readdir(out), { code: 'ENOENT' })

    const restored = await publish(out, mapped.approval, { rebind })
    assert.deepEqual(restored.unchanged.slice().sort(), [duplicate, move])
    assert.deepEqual(restored.changed, [])
    assert.deepEqual(restored.service.actions.slice().sort(), expectedTools)
    const { pin, identity } = restored.service
    assert.equal(identity.image, upgradeImage)
    const route = identity.textOperations.find((operation) => operation.name === move)
    assert.deepEqual(
      route.plan.map((s) => s.tool),
      [allowTool[1], up],
    )
    await assert.rejects(
      withLive(out, pin, { ...open, confirmEdit: true }, assert.fail),
      /DESKTOP_IMAGE_GRANT/,
    )
    await withLive(out, pin, { ...upgrade, confirmEdit: true }, async (client) => {
      const { tools } = await client.listTools()
      assert.deepEqual(tools.map((tool) => tool.name).sort(), expectedTools)
      for (const tool of [allowTool[0], up, down])
        await assert.rejects(call(client, tool, {}), /not found/)
      const value = '北岸\nCafé 3\n南岸'
      for (const [name, expected] of [
        [move, '北岸\n南岸\nCafé 3'],
        [duplicate, '北岸\nCafé 3\n南岸\n南岸'],
      ]) {
        assert.equal((await call(client, name, { value })).text, expected)
        assert.equal((await call(client, 'desktop_read', {})).text, expected)
        const { contents } = await client.readResource({ uri })
        assert.deepEqual(Buffer.from(contents[0].blob, 'base64'), Buffer.from(expected, 'utf8'))
      }
    })
    assert.deepEqual(await snapshot(original), before)
  },
)
