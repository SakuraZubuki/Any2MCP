import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { call } from '../dist/client.js'
import { createLive, reviewDesktop, withLive } from '../dist/live/index.js'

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

const upgradeImage = process.env.ANY2MCP_ATSPI_UPGRADE_IMAGE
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
