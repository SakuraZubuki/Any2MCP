import assert from 'node:assert/strict'
import { constants } from 'node:fs'
import { copyFile, mkdir, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Command } from 'commander'
import { commands, using } from '../walkthrough/support.mjs'
import { fixture } from './app.mjs'

const opts = new Command().requiredOption('--out <new-folder>').option('--installed').parse().opts()
const directory = resolve(opts.out)
await mkdir(dirname(directory), { recursive: true, mode: 0o700 })
await mkdir(directory, { mode: 0o700 })
const root = await realpath(directory)
const { run, save, read } = commands(root, opts.installed)
for (const file of ['lesson.json', 'jobs.csv', 'project.json']) {
  await copyFile(new URL(file, import.meta.url), join(root, file), constants.COPYFILE_EXCL)
}

const catalog = ['--tools', 'tools']
const checks = { verified: [], rejected: [] }
async function refuse(request, label, name, input) {
  const r = await request(name, input)
  assert.equal(r.isError, true, label)
  assert.equal(r.structuredContent, undefined, label)
  checks.rejected.push(label)
}
async function published(client) {
  const { tools } = await client.listTools()
  assert.deepEqual(
    tools.map((t) => t.name),
    ['job_quote'],
  )
  assert.equal(tools[0].annotations.readOnlyHint, true)
  assert.deepEqual(Object.keys(tools[0].inputSchema.properties), ['job'])
  assert.deepEqual(Object.keys(tools[0].outputSchema.properties), ['cents'])
}
async function verify(call, job, cents) {
  const actual = await call('job_quote', { job })
  assert.deepEqual(actual, { cents })
  checks.verified.push({ job, ...actual })
}

let app = await fixture()
try {
  const { url, origin } = app
  const port = Number(new URL(url).port)
  const learned = await run(
    'learn-wizard',
    url,
    '--confirm-wizard',
    '--name',
    'duplex_price',
    '--examples',
    'lesson.json',
    ...catalog,
  )
  assert.equal(learned.authorization, 'none')
  assert.deepEqual(learned.steps, [
    { fields: ['paper'], button: 0 },
    { fields: ['pages'], button: 0 },
    { fields: ['copies'], button: 1 },
  ])
  assert.equal(learned.output, 1)
  assert.equal(learned.candidates, 8)
  assert.deepEqual(learned.survivors, [2, 1, 1])
  assert.equal(learned.training, 3)
  assert.equal(learned.heldOut, 1)
  await save('learned.json', learned)
  // Teaching does not authorize later execution, even on the original local page.
  const before = app.audit.reads
  const input = { paper: 'Heavy', pages: '15', copies: '2' }
  const invoke = [
    'call',
    'duplex_price',
    JSON.stringify(input),
    ...catalog,
    '--only',
    'duplex_price',
  ]
  await assert.rejects(
    run(...invoke),
    /Each --only must refer to a learned tool with all required grants/,
  )
  assert.equal(app.audit.reads, before)
  checks.rejected.push('missing-origin')
  assert.deepEqual(await run(...invoke, '--allow-origin', origin), { result: '282' })

  await run('learn-dataset', 'jobs.csv', '--key', 'job', '--name', 'orders', ...catalog)
  const grants = ['--allow-origin', origin, '--allow-dataset', 'jobs.csv', '--confirm-samples']
  const generated = await run(
    'generate',
    'project.json',
    '--out',
    'bundle',
    ...catalog,
    ...grants,
    '--only',
    'duplex_price',
    '--only',
    'orders',
  )
  const { plan, verification, pin } = generated
  assert.deepEqual(
    plan.steps.map((s) => s.tool),
    ['orders', 'duplex_price'],
  )
  assert.deepEqual(plan.steps[0].args, { key: 'input.job' })
  assert.deepEqual(plan.steps[1].args, {
    paper: 'orders.value_1',
    pages: 'orders.value_3',
    copies: 'orders.value_2',
  })
  assert.equal(verification.passed, 3)
  await save('generated.json', generated)

  const config = (await read('bundle/mcp.json')).mcpServers.any2mcp
  const values = (flag) => config.args.filter((_, i, args) => args[i - 1] === flag).sort()
  assert.deepEqual(values('--pin'), [pin])
  assert.deepEqual(values('--only'), ['duplex_price', 'orders'])
  assert.deepEqual(values('--allow-origin'), [origin])
  assert.deepEqual(values('--allow-dataset'), [join(root, 'jobs.csv')])
  assert.deepEqual(config.args.filter((v) => v.startsWith('--allow-')).sort(), [
    '--allow-dataset',
    '--allow-origin',
  ])
  await using(config, async ({ client, call, request }) => {
    await published(client)
    await verify(call, 'P-104', '984')
    const reads = app.audit.reads
    await refuse(request, 'unknown-job', 'job_quote', { job: 'P-999' })
    await refuse(request, 'extra-input', 'job_quote', { job: 'P-104', copies: '1' })
    await refuse(request, 'internal-tool', 'duplex_price', input)
    assert.equal(app.audit.reads, reads)

    const original = app.page.html
    app.page.html = original.replace('45 * copies', '55 * copies')
    assert.notEqual(app.page.html, original)
    try {
      await refuse(request, 'changed-price', 'job_quote', { job: 'P-104' })
      assert.ok(app.audit.reads > reads)
    } finally {
      app.page.html = original
    }
  })

  const first = app.audit
  await app.close()
  app = await fixture(port)
  assert.equal(app.url, url)
  await using((await read('bundle/mcp.json')).mcpServers.any2mcp, async ({ client, call }) => {
    await published(client)
    await verify(call, 'P-105', '693')
  })
  const refresh = await run(
    'refresh',
    'project.json',
    '--bundle',
    'bundle',
    '--pin',
    pin,
    ...grants,
  )
  assert.equal(refresh.status, 'healthy')
  await save('refresh.json', refresh)
  assert.ok(first.reads && app.audit.reads)
  assert.equal(first.unexpected + app.audit.unexpected, 0)
  Object.assign(checks, {
    url,
    port,
    steps: learned.steps,
    output: learned.output,
    candidates: learned.candidates,
    survivors: learned.survivors,
    probes: learned.probes,
    plan: plan.steps,
    passed: verification.passed,
    refresh: refresh.status,
    restarted: true,
    reads: first.reads + app.audit.reads,
    unexpected: 0,
  })
  await save('checks.json', checks)
  console.log(JSON.stringify(checks, null, 2))
} finally {
  await app.close()
}
