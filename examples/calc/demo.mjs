import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { call, pipe, withClient } from '../../dist/client.js'
import { validation } from './validation.mjs'

export async function calcDemo() {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-calc-demo-'))
  try {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL('../../dist/cli.js', import.meta.url)),
        'discover-calc',
        '--tools',
        dir,
      ],
      { timeout: 90000 },
    ).catch((e) => {
      if (e.code === 1 && e.stdout) return e
      throw e
    })
    const { report } = JSON.parse(stdout)
    const { version, status, verified, skipped } = report
    const summary = { version, status, verified, skipped }
    if (!verified) return summary
    const names = ['calc_abs', 'calc_round_up', 'calc_subtract']
    const only = names.filter((name) =>
      report.checks.some((row) => row.name === name && row.status === 'verified'),
    )
    if (!only.length) return summary
    return await withClient(
      dir,
      { allowCalc: true, allowOrigin: [], allowWrite: [], only },
      async (client) => {
        const results = {}
        if (only.includes('calc_abs') && only.includes('calc_round_up')) {
          const result = await pipe(client, 'calc_abs.value', 'calc_round_up.value', {
            value: '-17.625',
          })
          assert.deepEqual(result, { value: '18' })
          results.absoluteCeiling = result.value
        }
        for (const id of ['calc_round_up', 'calc_subtract']) {
          if (!only.includes(id)) continue
          const [input, expected] = validation[id]
          const result = await call(client, id, input)
          assert.deepEqual(result, expected)
          results[id] = result.value
        }
        return { ...summary, results }
      },
    )
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await calcDemo(), null, 2))
