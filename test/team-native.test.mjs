import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { learned, saveTool } from '../dist/capability.js'
import { fromOpenAPI } from '../dist/openapi.js'
import { loadNativeSources } from '../dist/native/index.js'
import { draftTeam } from '../dist/team/contract.js'
import { teamRuntime } from '../dist/team/index.js'
import { document } from '../examples/demo.mjs'

test('team assigns only the exact approved native source to the relevant worker', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-team-native-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = join(root, 'tools')
  const team = join(root, 'stock-title.json')
  const source = resolve('examples/native/StockDesk.swift')
  const unrelated = resolve('examples/native/LetterDesk.swift')
  const [sourceDigest] = (await loadNativeSources([source])).keys()
  const field = (name) => ({ name, min: 1, max: 4096 })
  // Static catalog fixture only. No Swift program is compiled or run by this test.
  const stock = learned({
    name: 'stock',
    origin: 'native:appkit',
    path: '/stock',
    contract: {
      operation: 'stock',
      provider: 'native',
      sourceDigest,
      bridgeDigest: '1'.repeat(64),
      layoutDigest: '2'.repeat(64),
      route: { fields: [[0], [1]], button: [2], output: [3] },
      candidates: 2,
      training: 2,
      heldOut: 1,
      inputs: [field('held'), field('inventory')],
      outputs: [field('result')],
    },
  })
  const [other] = (await loadNativeSources([unrelated])).keys()
  const letter = learned({
    ...stock,
    name: 'letter',
    path: '/letter',
    contract: {
      ...stock.contract,
      operation: 'letter',
      sourceDigest: other,
      inputs: [field('heading')],
      route: { fields: [[0]], button: [2], output: [3] },
    },
  })
  const draft = draftTeam(
    'format-stock.json',
    {
      version: 1,
      inputs: { held: { type: 'string' }, inventory: { type: 'string' } },
      steps: [
        {
          id: 'balance',
          tool: 'stock',
          args: { held: 'input.held', inventory: 'input.inventory' },
        },
        { id: 'result', tool: 'letter', args: { heading: 'balance.result' } },
      ],
      outputs: { result: 'result.result' },
    },
    [stock, letter],
  )
  assert.deepEqual(
    Object.values(draft.roles).map((r) => r.tools),
    [['stock'], ['letter']],
  )
  await saveTool(dir, stock)
  const origin = 'http://127.0.0.1:8099'
  const [title] = fromOpenAPI(document, origin)
  await saveTool(dir, title)
  await writeFile(
    team,
    JSON.stringify({
      version: 1,
      roles: {
        panel: { tools: ['stock'], receives: ['input.held', 'input.inventory'] },
        editor: { tools: ['make_title'], receives: ['balance.result'] },
      },
      workflow: {
        version: 1,
        inputs: { held: { type: 'string' }, inventory: { type: 'string' } },
        steps: [
          {
            id: 'balance',
            tool: 'stock',
            args: { held: 'input.held', inventory: 'input.inventory' },
          },
          { id: 'title', tool: 'make_title', args: { topic: 'balance.result' } },
        ],
        outputs: { title: 'title.title' },
      },
    }),
  )
  const policy = { allowOrigin: [origin], allowWrite: [], allowNative: [unrelated, source] }
  await assert.rejects(
    teamRuntime(dir, { ...policy, allowNative: [unrelated] }, team),
    /TEAM_MISSING_GRANT/,
  )
  const runtime = await teamRuntime(dir, policy, team)
  try {
    const panel = runtime.roleConfig('panel').mcpServers.any2mcp_panel.args
    assert.equal(panel[panel.indexOf('--allow-native') + 1], source)
    for (const forbidden of [origin, unrelated, '--allow-origin', 'make_title'])
      assert.ok(!panel.includes(forbidden))
    const editor = runtime.roleConfig('editor').mcpServers.any2mcp_editor.args
    for (const forbidden of [source, unrelated, '--allow-native', 'stock'])
      assert.ok(!editor.includes(forbidden))
  } finally {
    await runtime.server.close().finally(runtime.stop)
  }
})
