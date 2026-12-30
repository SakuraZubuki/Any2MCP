import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { loadTools } from '../../dist/capability.js'
import { authorizedTools } from '../../dist/catalog.js'
import { call, withClient } from '../../dist/client.js'

// Explicitly running this example opens one isolated VS Code session to learn
// and a second one to call the resulting tool. No installed extension is needed.
export async function editorDemo() {
  const tools = await mkdtemp(join(tmpdir(), 'any2mcp-editor-demo-'))
  try {
    const name = 'keep_distinct_lines'
    const { stdout } = await promisify(execFile)(process.execPath, [
      fileURLToPath(new URL('../../dist/cli.js', import.meta.url)),
      'learn-editor',
      '--name',
      name,
      '--examples',
      fileURLToPath(new URL('lines.json', import.meta.url)),
      '--confirm-editor',
      '--tools',
      tools,
    ])
    const catalog = await loadTools(tools)
    assert.equal(catalog.length, 1)
    const policy = { allowOrigin: [], allowWrite: [] }
    assert.deepEqual(authorizedTools(catalog, policy), [])
    assert.doesNotMatch(
      stdout + JSON.stringify(catalog),
      /north|south|east|甲|乙|丙|examples\/editor\/lines\.json/,
    )
    const { version, command, training, heldOut, candidates } = catalog[0].contract
    assert.equal(command, 'editor.action.removeDuplicateLines')
    const result = await withClient(
      tools,
      { ...policy, allowEditor: true, only: [name] },
      async (client) => {
        const list = await client.listTools()
        assert.equal(list.tools.length, 1)
        assert.equal(list.tools[0].annotations.readOnlyHint, true)
        return call(client, name, { text: 'Lake\nForest\nForest\nCloud' })
      },
    )
    assert.deepEqual(result, { text: 'Lake\nForest\nCloud' })
    return { version, command, training, heldOut, candidates, result }
  } finally {
    await rm(tools, { recursive: true, force: true })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await editorDemo(), null, 2))
