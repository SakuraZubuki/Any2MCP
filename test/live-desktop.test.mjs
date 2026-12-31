import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, writeFile, rm, symlink, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createLive, liveRuntime, withLive, loadLive } from '../dist/live/index.js'
import { getDesktopSource, startApp, script } from '../dist/live/desktop-host.js'
import { call } from '../dist/client.js'

const grant = { confirmOpen: true, confirmEdit: true }
test('desktop grants require exact controls or a complete preview; checks precede opening or reading an app', async () => {
  for (const opts of [
    { allowControl: ['Amount'] },
    { confirmEdit: true },
    { confirmEdit: true, allowControl: ['X', 'X'] },
    { confirmEdit: true, allowControl: [' X'] },
    { confirmEdit: true, allowControl: ['X'], approveVisible: 'a'.repeat(64) },
    { confirmTrials: true },
    { confirmEdit: true, approveVisible: 'short' },
    { confirmEdit: true, allowControl: ['A'], only: ['desktop_read'], confirmTrials: true },
    { visible: true },
    { asset: ['script.js'] },
  ])
    await assert.rejects(
      getDesktopSource('never-open.app', opts),
      /^Error: DESKTOP_(SCOPE|TRIAL_SCOPE|APPROVAL)$/,
    )
  await assert.rejects(
    createLive('desktop', 'never-open.app', { out: 'never-publish' }),
    /LIVE_CONFIRM_OPEN/,
  )
})
test(
  'macOS desktop discovery, repeated isolated trials, scoped actions and independent MCP readback',
  {
    skip: process.platform !== 'darwin' || process.env.ANY2MCP_AX_TEST !== '1',
    timeout: 240000,
  },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-desktop-test-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['examples/desktop-live/build.mjs', '--out', join(root, 'apps')],
      { timeout: 150000 },
    )
    const { TripLedger, TitleLab } = JSON.parse(stdout)
    const preview = await createLive('desktop', TripLedger, {
      confirmOpen: true,
      out: join(root, 'preview'),
    })
    assert.deepEqual(preview.actions, ['desktop_read'])
    assert.deepEqual(
      preview.identity.candidates.map((c) => c.control.label),
      ['Amount', 'Nights', 'Include tax', 'Calculate'],
    )
    const out = join(root, 'service')
    await assert.rejects(
      createLive('desktop', TripLedger, { ...grant, approveVisible: '0'.repeat(64), out }),
      /DESKTOP_APPROVAL/,
    )
    await assert.rejects(
      createLive('desktop', TripLedger, { ...grant, allowControl: ['Not a button'], out }),
      /DESKTOP_SCOPE/,
    )
    const report = await createLive('desktop', TripLedger, {
      ...grant,
      approveVisible: preview.identity.approval,
      confirmTrials: true,
      out,
    })
    assert.equal(report.identity.trials.length, 4)
    assert.ok(report.identity.trials.every((t) => t.changed && t.before !== t.after))
    assert.deepEqual(report.actions, [
      'desktop_read',
      ...preview.identity.candidates.map((c) => c.name),
    ])
    assert.equal((await loadLive(out, report.pin, grant)).source.type, 'desktop')
    await assert.rejects(loadLive(out, report.pin, { confirmOpen: true }), /LIVE_CONFIRM_EDIT/)
    await withLive(out, report.pin, grant, async (client) => {
      const invoke = (name, value) => call(client, name, value === undefined ? {} : { value })
      const initial = await invoke('desktop_read')
      assert.equal(initial.controls[0].value, '')
      const props = (await client.listTools()).tools
      assert.ok(props[0]._meta['any2mcp/visible-controls'])
      assert.ok(props[1].annotations.destructiveHint && props[1].annotations.openWorldHint)
      for (const args of [
        { value: '8', pid: 999 },
        { value: '\n' },
        { value: 8 },
        { value: '9'.repeat(513) },
      ])
        assert.equal(
          (await client.callTool({ name: 'desktop_set_nights', arguments: args })).isError,
          true,
        )
      await invoke('desktop_set_amount', '125.00')
      await invoke('desktop_set_nights', '2')
      assert.match((await invoke('desktop_press_calculate')).text, /Total = USD 250.00/)
      await invoke('desktop_set_include_tax', true)
      assert.equal((await invoke('desktop_set_include_tax', true)).applied, false)
      await invoke('desktop_press_calculate')
      assert.match((await invoke('desktop_read')).text, /Total = USD 280.00/)
      await invoke('desktop_set_amount', '17.09')
      await invoke('desktop_set_nights', '3')
      assert.match((await invoke('desktop_press_calculate')).text, /Total = USD 57.42/)
    })
    const approved = await getDesktopSource(TripLedger, {})
    const app = await startApp(approved, await script())
    try {
      await assert.rejects(startApp(approved, await script()), /DESKTOP_RUNNING/)
      assert.equal((await app.read()).controls[0].value, '')
    } finally {
      await app.close()
    }
    const small = join(root, 'small')
    const scoped = await createLive('desktop', TitleLab, {
      ...grant,
      allowControl: ['标题', '显示字号'],
      out: small,
    })
    await withLive(small, scoped.pin, grant, async (client) => {
      const first = await call(client, 'desktop_read', {})
      const granted = first.controls.filter((c) => c.tool)
      assert.deepEqual(
        granted.map((c) => c.label),
        ['标题', '显示字号'],
      )
      await call(client, granted[0].tool, { value: 'Test' })
      const after = await call(client, granted[1].tool, {})
      assert.ok(after.controls.some((c) => c.label === '换算字号' && !c.tool))
      assert.equal(after.controls.filter((c) => c.tool).length, 1)
      assert.equal((await call(client, granted[1].tool, {})).applied, false)
    })
    const marker = join(TripLedger, 'Contents', 'new-resource')
    await writeFile(marker, 'changed')
    await assert.rejects(liveRuntime(out, report.pin, grant), /DESKTOP_CHANGED/)
    await rm(marker)
    await symlink(join(out, 'live.json'), marker)
    await assert.rejects(getDesktopSource(TripLedger, {}), /DESKTOP_LINK/)
    const m = JSON.parse(await readFile(join(out, 'live.json')))
    m.source.approval = 'f'.repeat(64)
    await writeFile(join(out, 'live.json'), JSON.stringify(m))
    await assert.rejects(loadLive(out, report.pin, grant), /LIVE_PIN/)
  },
)
