import { Command } from 'commander'
import { join, dirname, resolve } from 'node:path'
import { mkdir, copyFile, realpath } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { commands, using } from '../walkthrough/support.mjs'
import { venue, allowed, tools, stock, answers } from './venue.mjs'

const opts = new Command()
  .requiredOption('--out <folder>')
  .option('--installed')
  .option('--live')
  .parse()
  .opts()
const folder = resolve(opts.out)
await mkdir(dirname(folder), { recursive: true, mode: 0o700 })
await mkdir(folder, { mode: 0o700 })
const root = await realpath(folder)
const { run, save, read } = commands(root, opts.installed)
const app = await venue()
const tool = 'locate_hall'
const summary = { verified: [] }
let exported
try {
  await copyFile(stock, join(root, 'tickets.csv'))
  await save('request.json', app.request)
  const { files } = await run('discover-icu', '--tools', 'candidates')
  if (!tools.every((n) => files.includes(join('candidates', n + '.json'))))
    throw new Error('Requires ICU upper and lower')
  const permissions = [
    '--allow-dataset',
    'tickets.csv',
    '--allow-icu',
    '--allow-origin',
    app.origin,
    ...allowed.flatMap((n) => ['--allow-operation', n]),
    '--confirm-read',
    '--confirm-samples',
  ]
  const report = await run(
    'discover',
    'request.json',
    '--tools',
    'candidates',
    ...permissions,
    ...tools.flatMap((n) => ['--only', n]),
    '--confirm-handoffs',
    '--keep-examples',
    '--out',
    'bundle',
  )
  const { discovery, verification, pin } = report
  assert.equal(discovery.observedHandoffs, 0)
  assert.equal(verification.passed, 4)
  assert.deepEqual(
    discovery.path.map((e) => e.kind),
    ['dataset', 'catalog', 'table', 'spec'],
  )
  assert.deepEqual(
    discovery.path.map((e) => e.source),
    [5, 4, 3, 1],
  )
  assert.equal(discovery.path[1].name, 'icu_upper')
  assert.equal(discovery.path[3].operation, 'current_halls')
  const config = (await read('bundle/mcp.json')).mcpServers.any2mcp
  assert.ok(!config.args.includes('icu_lower'))
  const check = async (call, [ticket, hall]) => {
    assert.deepEqual(await call(tool, { ticket }), { hall })
    summary.verified.push(ticket)
  }
  const before = app.counts.previous
  await using(config, async ({ call, request, client }) => {
    assert.deepEqual(
      (await client.listTools()).tools.map((t) => t.name),
      [tool],
    )
    await check(call, answers[0])
    app.state.missing = true
    assert.equal((await request(tool, { ticket: 'T50' })).isError, true)
    app.state.missing = false
    app.state.drift = true
    assert.equal((await request(tool, { ticket: 'T50' })).isError, true)
    app.state.drift = false
    await check(call, answers[1])
  })
  const refresh = await run(
    'refresh',
    'bundle/evidence/project.json',
    '--bundle',
    'bundle',
    '--pin',
    pin,
    ...permissions,
  )
  assert.equal(refresh.status, 'healthy')
  assert.equal(app.counts.previous, before)
  assert.equal(app.counts.unknown, 0)
  await save('refresh.json', refresh)
  exported = {
    command: process.execPath,
    args: [
      fileURLToPath(new URL('./serve.mjs', import.meta.url)),
      root,
      new URL(app.origin).port,
      pin,
      ...(opts.installed ? [process.cwd()] : []),
    ],
    env: config.env,
  }
  await save('task.json', { mcpServers: { any2mcp_fair: exported } })
  Object.assign(summary, {
    pin,
    discovery,
    missingRefused: true,
    driftRefused: true,
    refresh: refresh.status,
    counts: app.counts,
  })
} finally {
  app.close()
}
await using(exported, async ({ client, call }) => {
  assert.deepEqual(
    (await client.listTools()).tools.map((t) => t.name),
    [tool],
  )
  for (const [ticket, hall] of answers.slice(2)) {
    assert.deepEqual(await call(tool, { ticket }), { hall })
    summary.verified.push(ticket)
  }
})
await save('checks.json', summary)
console.log(JSON.stringify(summary, null, 2))
if (opts.live) {
  const { withTrial } = await import('../trial/app.mjs')
  await withTrial(exported, {
    examples: { locate_hall: { ticket: 'T50' } },
    hints: { locate_hall: '从票号查书展的展厅名称。例如 T50、T61、T72、T83、T94。' },
  })
}
