import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { loadTools } from '../../dist/capability.js'
import { authorizedTools } from '../../dist/catalog.js'
import { call, withClient } from '../../dist/client.js'
import { commands } from '../walkthrough/support.mjs'

// Explicit opt-in opens one temporary test window for learning and one for MCP.
export async function editorChainDemo() {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-editor-chain-'))
  try {
    const name = 'normalize_label'
    const report = await commands(root).run(
      'learn-editor',
      '--max-steps',
      '2',
      '--name',
      name,
      '--examples',
      fileURLToPath(new URL('labels.json', import.meta.url)),
      '--confirm-editor',
      '--tools',
      'tools',
    )
    assert.equal(report.authorization, 'none')
    const tools = join(root, 'tools')
    const catalog = await loadTools(tools)
    assert.equal(catalog.length, 1)
    assert.doesNotMatch(
      JSON.stringify([catalog, report]),
      /stockCount|boxWidthCm|parcelWeight|STOCK_COUNT|BOX_WIDTH_CM|PARCEL_WEIGHT|labels\.json/,
    )
    const policy = { allowOrigin: [], allowWrite: [] }
    assert.deepEqual(authorizedTools(catalog, policy), [])
    const { version, command, chain, candidates, training, heldOut } = catalog[0].contract
    const actions = [command, chain?.second]
    assert.deepEqual(actions, [
      'editor.action.transformToSnakecase',
      'editor.action.transformToUppercase',
    ])
    const input = { text: 'deliveryZone' }
    const result = await withClient(
      tools,
      { ...policy, allowEditor: true, only: [name] },
      async (client) => {
        const list = await client.listTools()
        assert.deepEqual(
          list.tools.map((t) => t.name),
          [name],
        )
        assert.equal(list.tools[0].annotations.readOnlyHint, true)
        return call(client, name, input)
      },
    )
    assert.deepEqual(result, { text: 'DELIVERY_ZONE' })
    return { version, actions, candidates, training, heldOut, input, result }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await editorChainDemo(), null, 2))
