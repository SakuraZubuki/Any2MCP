import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { call, pipe, withClient } from '../../dist/client.js'
import { verifySuite } from '../../dist/verification/index.js'
import { validation } from './validation.mjs'

const file = (name) => fileURLToPath(new URL(name, import.meta.url))
async function cli(...args) {
  const result = await promisify(execFile)(process.execPath, [file('../../dist/cli.js'), ...args], {
    timeout: 40000,
  }).catch((error) => {
    if (args[0] === 'discover-units' && error.code === 1 && error.stdout) return error
    throw error
  })
  return JSON.parse(result.stdout)
}
export async function unitsDemo() {
  const tools = await mkdtemp(join(tmpdir(), 'any2mcp-units-'))
  try {
    const { report } = await cli('discover-units', '--tools', tools)
    const { status, version, listed, prefixes, reviewed, verified, skipped, checks } = report
    const summary = { status, version, listed, prefixes, reviewed, verified, skipped }
    if (!verified) return summary
    const cases = checks
      .filter((item) => item.status === 'verified')
      .map(({ name }) => {
        const [value, expected] = validation[name]
        return { name, tool: name, input: { value }, expected: { value: expected } }
      })
    const policy = { allowOrigin: [], allowWrite: [], allowUnits: true }
    const verification = await withClient(tools, policy, (c) =>
      verifySuite(c, { version: 1, cases }),
    )
    assert.equal(verification.summary.passed, verified)
    const result = { ...summary, validation: verification.summary }
    const only = ['panel_width', 'units_inch_to_cm', 'units_cm_to_meter']
    if (only.slice(1).every((id) => cases.some((c) => c.tool === id))) {
      const source = file('panels.csv')
      await cli(
        'learn-dataset',
        source,
        '--name',
        'panel_width',
        '--key',
        'panel',
        '--column',
        'width_inch',
        '--tools',
        tools,
      )
      result.panel = await withClient(
        tools,
        { ...policy, only, allowDataset: [source] },
        async (client) => {
          const key = 'Panel-B'
          const cm = await pipe(client, 'panel_width.value', 'units_inch_to_cm.value', { key })
          const meters = await call(client, 'units_cm_to_meter', cm)
          assert.deepEqual(cm, { value: '31.75' })
          assert.deepEqual(meters, { value: '0.3175' })
          return { key, cm: cm.value, meters: meters.value }
        },
      )
    }
    return result
  } finally {
    await rm(tools, { recursive: true, force: true })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await unitsDemo(), null, 2))
