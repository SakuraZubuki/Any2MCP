import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import { lstat, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { challenge, challengeProject } from '../dist/generate/challenge.js'
import { compareShortest, infer } from '../dist/generate/infer.js'
import { parseProject } from '../dist/generate/project.js'
import { learned, saveTool } from '../dist/capability.js'

const file = (name) => 'examples/challenge/' + name
const read = async (path) => JSON.parse(await readFile(path, 'utf8'))
const run = async (...args) =>
  JSON.parse(
    (await promisify(execFile)(process.execPath, ['dist/cli.js', ...args], { timeout: 60000 }))
      .stdout,
  )
const prices = file('prices.csv')
const probes = file('probes.json')
const answer = file('answer.json')
const task = file('task.json')
const policy = { allowOrigin: [], allowWrite: [], confirmSamples: true, allowDataset: [prices] }
async function temp(t) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-challenge-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const tools = join(root, 'tools')
  return { root, tools, out: join(root, 'next.json') }
}

test('CLI challenges shortest tied projections then generate verifies the untouched holdout through MCP', async (t) => {
  const { root, tools, out } = await temp(t)
  const grants = ['--tools', tools, '--allow-dataset', prices, '--confirm-samples']
  const cli = (...argv) => run('challenge', task, '--probes', probes, ...grants, ...argv)
  const bundle = join(root, 'bundle')
  const original = await read(task)
  await run('learn-dataset', prices, '--name', 'prices', '--tools', tools)
  await assert.rejects(run('generate', task, '--out', bundle, ...grants), /GENERATE_AMBIGUOUS/)
  const report = await cli()
  assert.equal(report.candidates, 3)
  assert.deepEqual(
    report.probes.map((r) => r.partitions),
    [[3], [2, 1], [1, 1, 1]],
  )
  assert.deepEqual(report.recommended, {
    probe: 3,
    status: 'split',
    fields: ['price'],
    partitions: [1, 1, 1],
    worstRemaining: 1,
    separatedPairs: 3,
  })
  assert.equal(report.stats.calls, 5)
  assert.equal(report.stats.cacheHits, 6)
  assert.deepEqual(await readdir(root), ['tools'])
  const updated = await cli('--answer', answer, '--out', out)
  assert.deepEqual(updated.refinement, { probe: 3, remaining: 1, training: 3, heldOut: 1 })
  assert.doesNotMatch(
    JSON.stringify([report, updated]),
    /AZ-01|CL-03|FP-06|Fountain pen|Glaze|"42"|"51"|online|value_4/,
  )
  assert.deepEqual(await read(task), original)
  const copy = await read(out)
  assert.deepEqual(copy.examples.at(-1), original.examples.at(-1))
  const verified = await read(answer)
  assert.deepEqual(copy.examples.splice(-2, 1), [
    { input: verified.input, output: verified.output },
  ])
  assert.deepEqual(copy.examples, original.examples)
  if (process.platform !== 'win32') assert.equal((await stat(out)).mode & 0o077, 0)
  const generated = await run('generate', out, '--out', bundle, ...grants)
  assert.equal(generated.verification.passed, 4)
  assert.equal(generated.plan.outputs.price, 'prices.value_4')
  const unique = await challenge(out, tools, await saveInputs(root, [{ sku: 'GL-07' }]), policy)
  assert.equal(unique.candidates, 1)
  assert.equal(unique.recommended, null)
  assert.equal(unique.stats.probeCalls, 0)
})

async function saveInputs(root, inputs) {
  const file = join(root, 'inputs.json')
  await writeFile(file, JSON.stringify({ version: 1, inputs }))
  return file
}

test('decline conflicting or uninformative answers, allow partial refinement without choosing a winner', async (t) => {
  const { root, tools, out } = await temp(t)
  await run('learn-dataset', prices, '--name', 'prices', '--tools', tools)
  const source = join(root, 'granted.json')
  await writeFile(source, JSON.stringify({ ...(await read(task)), sources: 'granted' }))
  const verified = join(root, 'verified.json')
  const analyze = async (patch, destination = out) => {
    await writeFile(verified, JSON.stringify({ ...(await read(answer)), ...patch }))
    return challenge(
      source,
      tools,
      probes,
      { ...policy, discover: true },
      { answer: verified, out: destination },
    )
  }
  await assert.rejects(challenge(task, tools, probes, policy, { out }), /ANSWER_AND_OUT/)
  await assert.rejects(analyze({ probe: 2 }), /ANSWER_INPUT/)
  await assert.rejects(analyze({}, source), /DESTINATION_EXISTS/)
  await assert.rejects(analyze({}, join(tools, 'accidental.json')), /CATALOG_DESTINATION/)
  await assert.rejects(analyze({ output: { product: 'Fountain pen' } }), /GENERATE_FIELDS/)
  await assert.rejects(analyze({ output: { product: 'secret-conflict', price: '42' } }), {
    message: 'CHALLENGE_ANSWER_CONFLICT',
  })
  await assert.rejects(
    analyze({ probe: 1, input: { sku: 'DV-04' }, output: { product: 'Dividers', price: '16' } }),
    /NOT_SEPARATING/,
  )
  await assert.rejects(lstat(out), { code: 'ENOENT' })
  const partial = await analyze({
    probe: 2,
    input: { sku: 'ES-05' },
    output: { product: 'Easel', price: '82' },
  })
  assert.equal(partial.refinement.remaining, 2)
  assert.equal((await read(out)).sources, 'granted')
  const bundle = join(root, 'bundle')
  const generate = (path) =>
    run(
      'generate',
      path,
      '--out',
      bundle,
      '--confirm-samples',
      '--tools',
      tools,
      '--discover',
      '--allow-dataset',
      prices,
    )
  await assert.rejects(generate(out), /GENERATE_AMBIGUOUS/)

  // This value selects the list price, which does fit the training data. Only
  // the independent final example can expose this business mistake.
  const mistaken = join(root, 'list-price.json')
  const plausible = await analyze({ output: { product: 'Fountain pen', price: '55' } }, mistaken)
  assert.equal(plausible.refinement.remaining, 1)
  await assert.rejects(generate(mistaken), /GENERATE_HOLDOUT_FAILED/)
  await assert.rejects(lstat(bundle), { code: 'ENOENT' })
})

// Three different second steps depend on the same first lookup. Count real
// requests at the local application independently of the server's MCP counters.
async function shop(t) {
  const seen = []
  const ids = ['training-a', 'training-b', 'reserved', 'regular', 'sale', 'promo', 'missing']
  const server = createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost')
    const key = u.searchParams.get('key')
    seen.push([req.method, u.pathname, key])
    if (key === 'missing') return res.writeHead(404).end('hidden-error-detail')
    const code = ids.indexOf(key.replace(/^ref-/, ''))
    const value =
      u.pathname === '/resolve'
        ? 'ref-' + key
        : code < 4
          ? 'quote' + code
          : code === 4 && u.pathname !== '/online'
            ? 'sale'
            : u.pathname + '-private'
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ value }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const origin = 'http://127.0.0.1:' + server.address().port
  const field = { type: 'string', minLength: 1, maxLength: 40 }
  const sources = ['resolve', 'retail', 'local', 'online'].map((name) => ({
    name,
    kind: 'spec',
    operation: name,
    origin,
    from: [name === 'resolve' ? 'input.sku' : 'resolve.value'],
    document: {
      openapi: '3.1.0',
      info: { title: 'quotes', version: '1' },
      paths: {
        ['/' + name]: {
          get: {
            operationId: name,
            parameters: [{ name: 'key', in: 'query', required: true, schema: field }],
            responses: {
              200: {
                description: 'a lookup',
                content: {
                  'application/json': {
                    schema: {
                      type: 'object',
                      additionalProperties: false,
                      properties: { value: field },
                      required: ['value'],
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  }))
  const project = parseProject({
    version: 1,
    name: 'quote',
    sources,
    maxSteps: 2,
    maxCalls: 21,
    examples: ids.slice(0, 3).map((sku, i) => ({ input: { sku }, output: { price: 'quote' + i } })),
  })
  return {
    seen,
    project,
    grants: { allowOrigin: [origin], allowWrite: [], confirmSamples: true },
    inputs: { version: 1, inputs: ids.slice(3).map((sku) => ({ sku })) },
  }
}

test('multi-step alternatives share calls, failed reads provide no evidence and the held-out SKU never reaches an app', async (t) => {
  const { seen, project, grants, inputs } = await shop(t)
  const { tools } = await temp(t)
  const report = await challengeProject(project, tools, inputs, grants)
  assert.equal(report.candidates, 3)
  assert.equal(report.stats.depth, 2)
  assert.equal(report.stats.trainingCalls, 8)
  assert.equal(report.stats.probeCalls, 13)
  assert.equal(report.stats.calls, seen.length)
  assert.equal(seen.length, 21)
  assert.equal(seen.filter(([, path]) => path === '/resolve').length, 6)
  assert.ok(seen.every(([method, , key]) => method === 'GET' && !key.includes('reserved')))
  assert.equal(report.recommended.probe, 3)
  assert.deepEqual(
    report.probes.map((s) => s.status),
    ['same', 'split', 'split', 'unavailable'],
  )
  assert.doesNotMatch(
    JSON.stringify(report),
    /private|hidden-error-detail|promo|reserved|quote0|training-a/,
  )
  seen.length = 0
  const inconclusive = await challengeProject(
    project,
    tools,
    { version: 1, inputs: [{ sku: 'regular' }, { sku: 'missing' }] },
    grants,
  )
  assert.equal(inconclusive.recommended, null)
  assert.deepEqual(
    inconclusive.probes.map((s) => s.status),
    ['same', 'unavailable'],
  )
  seen.length = 0
  await assert.rejects(
    challengeProject({ ...project, maxCalls: 9 }, tools, inputs, grants),
    /GENERATE_CALL_LIMIT/,
  )
  assert.equal(seen.length, 9)
})

test('bad probes, absent grants and write-capable sources are rejected before sampling', async (t) => {
  const { seen, project, grants, inputs } = await shop(t)
  const { tools } = await temp(t)
  const attempt = (rows) => challengeProject(project, tools, { version: 1, inputs: rows }, grants)
  for (const rows of [
    [],
    [{ sku: 'training-a' }],
    [{ sku: 'reserved' }],
    [{ sku: 'x' }, { sku: 'x' }],
    [{ sku: 'x' }, { different: 'y' }],
    [{ sku: 3 }],
    [{ token: 'private' }],
    Array.from({ length: 17 }, (_, i) => ({ sku: String(i) })),
  ])
    await assert.rejects(attempt(rows), /CHALLENGE_/)
  for (const patch of [
    { allowOrigin: [] },
    { confirmSamples: false },
    { allowWrite: ['write'] },
    { team: 'file' },
    { workflow: ['file'] },
    { writeJournal: 'dir' },
  ])
    await assert.rejects(
      challengeProject(project, tools, inputs, { ...grants, ...patch }),
      /GENERATE_/,
    )
  await saveTool(
    tools,
    learned({
      name: 'write',
      origin: grants.allowOrigin[0],
      path: '/form',
      contract: {
        provider: 'form',
        form: 'Edit',
        button: 'Save',
        output: 'Done',
        inputs: [{ name: 'sku', min: 1, max: 64 }],
        method: 'post',
        action: '/save',
        match: 'sku',
        labels: ['Item'],
      },
    }),
  )
  await assert.rejects(
    challengeProject(
      { ...project, sources: [{ kind: 'catalog', name: 'write' }] },
      tools,
      inputs,
      grants,
    ),
    /WRITE_FORBIDDEN/,
  )
  assert.equal(seen.length, 0)
})

test('candidate ceiling aborts without sampling a biased subset, ordinary inference still refuses at two', async () => {
  const field = { type: 'string' }
  const names = Array.from({ length: 9 }, (_, i) => 'field_' + i)
  const tool = { name: 'wide', contract: { provider: 'test' }, evidence: { fingerprint: 'test' } }
  const inputSchema = { type: 'object', properties: { x: field }, required: ['x'] }
  const outputSchema = {
    type: 'object',
    properties: Object.fromEntries(names.map((n) => [n, field])),
    required: names,
  }
  const calls = []
  const client = {
    listTools: async () => ({
      tools: [
        {
          name: 'wide',
          annotations: { readOnlyHint: true, destructiveHint: false },
          inputSchema,
          outputSchema,
          _meta: { 'any2mcp.dev/fingerprint': 'test', 'any2mcp.dev/provider': 'test' },
        },
      ],
    }),
    callTool: async ({ arguments: { x } }) => {
      calls.push(x)
      return { structuredContent: Object.fromEntries(names.map((n) => [n, x])) }
    },
  }
  const training = ['a', 'b'].map((x) => ({ input: { x }, output: { y: x, z: x } }))
  const settings = {
    version: 1,
    name: 'many',
    sources: [{ name: 'wide', kind: 'catalog' }],
    training,
    maxCalls: 32,
    maxSteps: 1,
  }
  await assert.rejects(infer(client, settings, [tool]), /GENERATE_AMBIGUOUS/)
  await assert.rejects(
    compareShortest(client, settings, [tool], [{ x: 'probe' }]),
    /CHALLENGE_CANDIDATE_LIMIT/,
  )
  assert.deepEqual(calls, ['a', 'b', 'a', 'b'])
})
