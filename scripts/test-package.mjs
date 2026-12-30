import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const npm = process.env.npm_execpath
const run = (cwd, cmd, ...args) =>
  execFileSync(cmd, args, { cwd, encoding: 'utf8', timeout: 120000 })
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const pack = JSON.parse(run(root, process.execPath, npm, '--silent', 'run', 'pack:local'))
assert.equal(
  createHash('sha256')
    .update(await readFile(pack.file))
    .digest('hex'),
  pack.sha256,
)
const temp = await mkdtemp(join(tmpdir(), 'any2mcp-install-'))
try {
  run(
    temp,
    process.execPath,
    npm,
    'install',
    '--prefix',
    temp,
    '--ignore-scripts',
    '--no-fund',
    '--no-audit',
    '--prefer-offline',
    pack.file,
  )
  const installed = join(temp, 'node_modules', 'any2mcp')
  const metadata = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'))
  assert.equal(metadata.private, true)
  assert.equal(metadata.scripts, undefined)
  assert.deepEqual(metadata.dependencies, pkg.dependencies)
  const cli = join(temp, 'node_modules', '.bin', 'any2mcp')
  assert.equal(run(temp, cli, '--version').trim(), pkg.version)
  const request = (...args) => JSON.parse(run(temp, cli, ...args))
  const kit = request('learn-kit', '--out', 'tools')
  const flags = ['--tools', 'tools', '--allow-pack', 'sort', '--only', 'sort_unique']
  assert.deepEqual(
    request('call', 'sort_unique', JSON.stringify({ text: 'z\na\nz\n' }), ...flags),
    { text: 'a\nz\n' },
  )
  const config = request('config', ...flags).mcpServers.any2mcp
  assert.ok(config.args.includes('--only'))
  const result = request(
    'verify',
    join(root, 'examples/verification/local-tools.json'),
    '--tools',
    'tools',
    '--allow-pack',
    'sort',
    '--allow-pack',
    'wc',
  )
  assert.ok(result.ok)
  console.log(
    JSON.stringify(
      {
        version: pkg.version,
        sha256: pack.sha256,
        verifiedTools: kit.total,
        readChecks: result.summary.passed,
        installed: true,
      },
      null,
      2,
    ),
  )
} finally {
  await rm(temp, { recursive: true, force: true })
}
