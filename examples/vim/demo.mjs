import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
import { loadTools } from '../../dist/capability.js'
import { authorizedTools } from '../../dist/catalog.js'
import { call, withClient } from '../../dist/client.js'

export async function vimDemo() {
  const tools = await mkdtemp(join(tmpdir(), 'any2mcp-vim-demo-'))
  try {
    const name = 'sort_distinct_lines'
    const { stdout } = await promisify(execFile)(process.execPath, [
      fileURLToPath(new URL('../../dist/cli.js', import.meta.url)),
      'learn-vim',
      '--name',
      name,
      '--examples',
      fileURLToPath(new URL('lines.json', import.meta.url)),
      '--confirm-vim',
      '--tools',
      tools,
    ])
    const catalog = await loadTools(tools)
    const policy = { allowOrigin: [], allowWrite: [] }
    assert.equal(catalog.length, 1)
    assert.deepEqual(authorizedTools(catalog, policy), [])
    assert.doesNotMatch(
      stdout + JSON.stringify(catalog),
      /pear|apple|orange|fjord|东馆|西馆|南馆|\/usr\/bin\/vim/,
    )
    const { version, command, candidates, training, heldOut } = catalog[0].contract
    assert.equal(command, 'sort_unique')
    const result = await withClient(
      tools,
      { ...policy, allowVim: true, only: [name] },
      async (client) => {
        const { tools } = await client.listTools()
        assert.equal(tools.length, 1)
        assert.equal(tools[0].annotations.readOnlyHint, true)
        return call(client, name, { text: 'B-12\nA-03\nB-12\nC-02\nA-03\n' })
      },
    )
    assert.deepEqual(result, { text: 'A-03\nB-12\nC-02\n' })
    return { version, command, candidates, training, heldOut, result }
  } finally {
    await rm(tools, { recursive: true, force: true })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await vimDemo(), null, 2))
