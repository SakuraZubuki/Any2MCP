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

export async function vimChainDemo() {
  const tools = await mkdtemp(join(tmpdir(), 'any2mcp-vim-chain-'))
  try {
    const name = 'canonical_parts'
    const { stdout } = await promisify(execFile)(process.execPath, [
      fileURLToPath(new URL('../../dist/cli.js', import.meta.url)),
      'learn-vim',
      '--name',
      name,
      '--examples',
      fileURLToPath(new URL('lines.json', import.meta.url)),
      '--max-steps',
      '2',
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
      /Zulu|zulu|BRAVO|Forest|TECH|\/dev\/fd|\/usr\/bin|normal!/,
    )
    const { version, command, chain, candidates, training, heldOut } = catalog[0].contract
    const steps = [command, chain.second]
    assert.deepEqual(steps, ['lowercase', 'sort_unique'])
    assert.deepEqual(JSON.parse(stdout).steps, steps)
    assert.equal(JSON.parse(stdout).authorization, 'none')
    assert.match(chain.witnessDigest, /^[a-f0-9]{64}$/)
    const result = await withClient(
      tools,
      { ...policy, allowVim: true, only: [name] },
      async (client) => {
        const { tools: listed } = await client.listTools()
        assert.equal(listed.length, 1)
        assert.match(listed[0].description, /lowercase then sort_unique/)
        assert.equal(listed[0].annotations.readOnlyHint, true)
        return call(client, name, { text: 'Kit-02\nSLOT-9\nkit-02\nA-01\nslot-9\n' })
      },
    )
    assert.deepEqual(result, { text: 'a-01\nkit-02\nslot-9\n' })
    return { version, steps, candidates, training, heldOut, result }
  } finally {
    await rm(tools, { recursive: true, force: true })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await vimChainDemo(), null, 2))
