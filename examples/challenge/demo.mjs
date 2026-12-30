import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { call } from '../../dist/client.js'

const temp = await mkdtemp(join(tmpdir(), 'any2mcp-prices-'))
const file = (path) => fileURLToPath(new URL(path, import.meta.url))
const cli = async (...args) =>
  JSON.parse(
    (
      await promisify(execFile)(process.execPath, [file('../../dist/cli.js'), ...args], {
        cwd: temp,
      })
    ).stdout,
  )
const client = new Client({ name: 'quote-demo', version: '1' })
try {
  const data = file('prices.csv')
  await cli('learn-dataset', data, '--name', 'prices', '--tools', 'tools')
  const grants = ['--confirm-samples', '--tools', 'tools', '--allow-dataset', data]
  const task = file('task.json')
  await assert.rejects(cli('generate', task, '--out', 'bundle', ...grants), /GENERATE_AMBIGUOUS/)
  const challenge = ['challenge', task, '--probes', file('probes.json'), ...grants]
  const evidence = await cli(...challenge)
  assert.equal(evidence.candidates, 3)
  assert.equal(evidence.recommended.probe, 3)
  assert.deepEqual(evidence.recommended.fields, ['price'])
  // The shop owner separately verified the online quote in answer.json.
  const { refinement } = await cli(
    ...challenge,
    '--answer',
    file('answer.json'),
    '--out',
    'updated.json',
  )
  const bundle = await cli('generate', 'updated.json', '--out', 'bundle', ...grants)
  assert.equal(bundle.verification.passed, 4)
  const { mcpServers } = JSON.parse(await readFile(join(temp, 'bundle', 'mcp.json'), 'utf8'))
  await client.connect(new StdioClientTransport(mcpServers.any2mcp))
  assert.deepEqual(await call(client, 'web_quote', { sku: 'GL-07' }), {
    product: 'Glaze',
    price: '41',
  })
  console.log(
    JSON.stringify(
      { ...evidence, refinement, verification: bundle.verification, newQuoteVerified: true },
      null,
      2,
    ),
  )
} finally {
  await client.close()
  await rm(temp, { recursive: true, force: true })
}
