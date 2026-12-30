import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { fromLocalTool, learned, saveTool } from '../dist/capability.js'
import { discoverHelp } from '../dist/help/index.js'
import { locate, readUsage } from '../dist/help/recipes.js'
import { discoverPandoc } from '../dist/pandoc.js'
import { createServer } from '../dist/server.js'
import { synthesize } from '../dist/synthesis/index.js'
import { discoverPacks } from '../dist/toolpacks/index.js'
import { planWorkflow, runWorkflow } from '../dist/workflows/index.js'

const scores = JSON.parse(await readFile('examples/synthesis/scores.json', 'utf8'))
const words = JSON.parse(await readFile('examples/synthesis/words.json', 'utf8'))
const tools = (await discoverPacks()).tools.map(fromLocalTool)
const jq = await locate('jq').catch(() => undefined)
if (jq) {
  const help = await discoverHelp('jq', await readUsage('jq', jq))
  tools.push(...help.tools.map(fromLocalTool))
}
tools.push(...(await discoverPandoc().catch(() => [])))

// All successful calls go through the production MCP server and installed programs.
function live(title, names, exercise) {
  const allowed = tools.filter((t) => names.includes(t.name))
  const missing = names.filter((n) => !allowed.some((t) => t.name === n))
  test(
    title,
    { skip: missing.length > 0 && 'Not installed or unverified: ' + missing.join(', ') },
    async () => {
      const { server, stop } = createServer(allowed, {
        allowOrigin: [],
        allowWrite: [],
        allowPandoc: true,
        allowHelp: ['jq'],
        allowPack: allowed
          .filter((t) => t.contract.provider === 'pack')
          .map((t) => t.contract.pack),
      })
      const [outside, inside] = InMemoryTransport.createLinkedPair()
      const client = new Client({ name: 'synthesis-test', version: '1' })
      try {
        await server.connect(inside)
        await client.connect(outside)
        await exercise(client, allowed)
      } finally {
        await client.close()
        await server.close()
        await stop()
      }
    },
  )
}

function trace(client) {
  const calls = []
  return {
    calls,
    listTools: () => client.listTools(),
    callTool: (params) => {
      calls.push(params)
      return client.callTool(params)
    },
  }
}

live(
  'synthesize a TSV projection and numeric sort, including the enum and an independent replay',
  ['cut_tsv_column', 'sort_numeric', 'cut_tsv_drop_first', 'sort_lines'],
  async (client, allowed) => {
    const logged = trace(client)
    const result = await synthesize(logged, scores, allowed)
    const { workflow, plan, search } = result
    assert.equal(search.calls, logged.calls.length)
    assert.equal(search.examples, 3)
    assert.equal(search.training, 2)
    assert.equal(search.holdout, 1)
    assert.equal(search.depth, 2)
    assert.ok(search.rejected > 0)
    assert.equal(logged.calls.at(-2).arguments.text, scores.examples.at(-1).input)
    assert.equal(
      logged.calls.filter((c) => c.arguments.text === scores.examples.at(-1).input).length,
      1,
    )
    assert.deepEqual(
      workflow.steps.map((s) => s.tool),
      ['cut_tsv_column', 'sort_numeric'],
    )
    assert.deepEqual(workflow.steps[0].args.column, { constant: '2' })
    assert.equal(workflow.steps[1].args.text, 'step_1.text')
    assert.deepEqual(plan.steps[0].args.column, { constant: true })
    assert.ok(plan.steps.every((s) => s.effect === 'read'))
    assert.deepEqual(result, await synthesize(client, scores, allowed.slice().reverse()))
    assert.deepEqual(await runWorkflow(client, workflow, { text: 'A\t50\tred\nB\t6\tblue' }), {
      text: '6\n50\n',
    })
    for (const { input, output } of scores.examples) {
      assert.equal(JSON.stringify(result).includes(JSON.stringify(input)), false)
      assert.equal(JSON.stringify(result).includes(JSON.stringify(output)), false)
    }
    for (const [field, value] of [
      ['column', '9'],
      ['text', 'constant'],
    ]) {
      const changed = structuredClone(workflow)
      changed.steps[0].args[field] = { constant: value }
      await assert.rejects(planWorkflow(client, changed), /INVALID_CONSTANT/)
    }
  },
)

live(
  'a shortest path beats longer compositions, and a strict budget includes the holdout',
  ['sort_unique', 'wc_lines'],
  async (client, allowed) => {
    const one = {
      examples: [
        { input: 'Z\nB\nZ', output: 'B\nZ\n' },
        { input: '2\n1\n2', output: '1\n2\n' },
      ],
    }
    const { search } = await synthesize(client, one, allowed)
    assert.equal(search.depth, 1)
    assert.equal(search.calls, 3)
    for (const maxCalls of [1, 2]) {
      const logged = trace(client)
      await assert.rejects(
        synthesize(logged, { ...one, maxCalls }, allowed),
        /SYNTHESIS_BUDGET_EXHAUSTED/,
      )
      assert.equal(logged.calls.length, maxCalls)
    }
    await assert.rejects(
      synthesize(client, { ...words, maxSteps: 1 }, allowed),
      /SYNTHESIS_NO_MATCH/,
    )
    const result = await synthesize(client, words, allowed)
    assert.deepEqual(
      result.workflow.steps.map((s) => s.tool),
      ['sort_unique', 'wc_lines'],
    )
    assert.ok(result.search.cached > 0)
    const bad = structuredClone(words)
    bad.examples.at(-1).output = 'private expected value'
    await assert.rejects(synthesize(client, bad, allowed), {
      message: 'SYNTHESIS_VALIDATION_FAILED',
    })
  },
)

live(
  'preserve ties when two named prefixes have the same intermediate result',
  ['sort_lines', 'sort_unique', 'wc_lines'],
  async (client, allowed) => {
    const logged = trace(client)
    const examples = [
      { input: 'unique-one\nunique-two', output: '2' },
      { input: 'private\nprivate', output: '1' },
    ]
    await assert.rejects(synthesize(logged, { examples }, allowed), {
      message: 'SYNTHESIS_AMBIGUOUS sort_lines -> wc_lines | sort_unique -> wc_lines',
    })
    assert.ok(logged.calls.every((c) => !c.arguments.text.includes('private')))
  },
)

live(
  'distinguish equivalent enum variants without copying input into the error',
  ['head_lines'],
  async (client, allowed) => {
    const examples = [
      { input: 'private', output: 'private\n' },
      { input: 'two\nlines', output: 'two\n' },
    ]
    await assert.rejects(synthesize(client, { examples }, allowed), {
      message: 'SYNTHESIS_AMBIGUOUS head_lines(limit=1) | head_lines(limit=3)',
    })
  },
)

live(
  'synthesize across help and pack providers',
  ['help_jq_unquote_text', 'sort_unique'],
  async (client, allowed) => {
    const examples = [
      { input: JSON.stringify('z\na\nz'), output: 'a\nz\n' },
      { input: JSON.stringify('b\nb\nc'), output: 'b\nc\n' },
    ]
    const { workflow } = await synthesize(client, { examples }, allowed)
    assert.deepEqual(
      workflow.steps.map((s) => s.tool),
      ['help_jq_unquote_text', 'sort_unique'],
    )
  },
)

live(
  'combine a sandboxed Pandoc conversion with a counter',
  ['pandoc_markdown_to_plain', 'wc_words'],
  async (client, allowed) => {
    const examples = [
      { input: '# Winter sun', output: '2' },
      { input: '## Early spring rain', output: '3' },
    ]
    const { workflow } = await synthesize(client, { examples }, allowed)
    assert.deepEqual(
      workflow.steps.map((s) => s.tool),
      ['pandoc_markdown_to_plain', 'wc_words'],
    )
  },
)

test('reject invalid requests before any catalog access', async () => {
  const requests = [
    null,
    { examples: [] },
    { examples: [words.examples[0]] },
    { examples: Array(9).fill(words.examples[0]) },
    { examples: [words.examples[0], words.examples[0]] },
    { examples: [{ input: 'x\0', output: 'secret' }, words.examples[0]] },
    { examples: [{ input: 'x', output: '\ud800' }, words.examples[0]] },
    { examples: [{ input: 'x'.repeat(4097), output: '' }, words.examples[0]] },
    { ...words, command: 'unreviewed' },
    { ...words, maxCalls: 5001 },
    { ...words, maxSteps: 5 },
  ]
  for (const request of requests)
    await assert.rejects(synthesize({}, request, []), { message: 'SYNTHESIS_INVALID_REQUEST' })
})

live(
  'recheck metadata, read-only hints, schema and scope before invoking an operation',
  ['cut_tsv_column'],
  async (client, allowed) => {
    const original = (await client.listTools()).tools[0]
    for (const mutate of [
      (t) => delete t._meta,
      (t) => (t._meta['any2mcp.dev/provider'] = 'openapi'),
      (t) => (t._meta['any2mcp.dev/fingerprint'] = '0'.repeat(64)),
      (t) => (t.annotations.readOnlyHint = false),
      (t) => (t.annotations.destructiveHint = true),
      (t) => t.inputSchema.properties.column.enum.push('9'),
      (t) => (t.inputSchema.properties.text.maxLength = 3000),
      (t) => (t.outputSchema.required = []),
    ]) {
      const changed = structuredClone(original)
      mutate(changed)
      const logged = trace(client)
      logged.listTools = async () => ({ tools: [changed] })
      await assert.rejects(synthesize(logged, scores, allowed), {
        message: 'SYNTHESIS_CATALOG_MISMATCH',
      })
      assert.equal(logged.calls.length, 0)
    }
    const changed = trace(client)
    let lists = 0
    changed.listTools = async () => ({ tools: ++lists === 1 ? [original] : [] })
    await assert.rejects(synthesize(changed, scores, allowed), /SYNTHESIS_CATALOG_MISMATCH/)
    assert.equal(changed.calls.length, 0)
    const logged = trace(client)
    await assert.rejects(synthesize(logged, scores, []), /SYNTHESIS_NO_CANDIDATES/)
    assert.equal(logged.calls.length, 0)
  },
)

live(
  'even an explicitly authorized web action and a matching web text converter stay out of search',
  ['wc_words'],
  async (client, allowed) => {
    const field = { name: 'text', min: 1, max: 4096 }
    const target = { origin: 'http://127.0.0.1:3001', path: '/convert' }
    const web = learned({
      ...target,
      name: 'wc_web',
      contract: { provider: 'openapi', inputs: [field], outputs: [field] },
    })
    const write = learned({
      ...target,
      name: 'save',
      contract: {
        provider: 'form',
        inputs: [field],
        form: 'Entry',
        button: 'Save',
        output: 'Done',
        action: '/convert',
        method: 'post',
        labels: ['Word'],
        match: 'text',
      },
    })
    const logged = trace(client)
    const template = (await client.listTools()).tools[0]
    logged.listTools = async () => ({
      tools: [
        template,
        ...[web, write].map((t) => ({
          ...template,
          name: t.name,
          _meta: {
            'any2mcp.dev/provider': t.contract.provider,
            'any2mcp.dev/fingerprint': t.evidence.fingerprint,
          },
        })),
      ],
    })
    const examples = [
      { input: 'one two', output: '2' },
      { input: 'one', output: '1' },
    ]
    const { search } = await synthesize(logged, { examples }, [...allowed, web, write])
    assert.equal(search.tools, 1)
    assert.deepEqual(
      logged.calls.map((c) => c.name),
      ['wc_words', 'wc_words'],
    )
  },
)

live(
  'discard transport errors and invalid responses without echoing sample data',
  ['wc_words'],
  async (client, allowed) => {
    for (const callTool of [
      async () => {
        throw new Error('private raw example')
      },
      async () => ({ structuredContent: { text: 'private raw example', extra: 1 } }),
      async () => ({ structuredContent: { text: '\0' } }),
    ])
      await assert.rejects(synthesize({ ...trace(client), callTool }, words, allowed), {
        message: 'SYNTHESIS_MCP_FAILED',
      })
  },
)

test(
  'stdio CLI publishes a reusable workflow only after verification and never overwrites a file',
  { timeout: 60000 },
  async (t) => {
    const selected = tools.filter((t) => ['sort_numeric', 'cut_tsv_column'].includes(t.name))
    if (selected.length !== 2) return t.skip('cut and numeric sort required')
    const dir = await mkdtemp(join(tmpdir(), 'any2mcp-synthesis-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const manifests = join(dir, 'tools')
    for (const tool of selected) await saveTool(manifests, tool)
    const cli = async (...args) =>
      JSON.parse(
        (
          await promisify(execFile)(process.execPath, [
            'dist/cli.js',
            ...args,
            '--tools',
            manifests,
            '--allow-pack',
            'cut',
            '--allow-pack',
            'sort',
            '--only',
            'cut_tsv_column',
            '--only',
            'sort_numeric',
          ])
        ).stdout,
      )
    const file = join(dir, 'scores.json')
    const sample = 'examples/synthesis/scores.json'
    const report = await cli('synthesize', sample, '--out', file)
    const raw = await readFile(file, 'utf8')
    assert.equal(report.search.depth, 2)
    assert.equal(report.search.variants, 9)
    assert.deepEqual(JSON.parse(raw).steps[0].args.column, { constant: '2' })
    assert.doesNotMatch(raw + JSON.stringify(report), /梨|梅|west|north/)
    assert.deepEqual(await cli('plan', file), report.plan)
    const input = JSON.stringify({ text: 'new\t8\nother\t4' })
    assert.deepEqual(await cli('run', file, input), { text: '4\n8\n' })
    assert.deepEqual(await cli('call', 'scores', input, '--workflow', file), { text: '4\n8\n' })
    await assert.rejects(cli('synthesize', sample, '--out', file), /EEXIST/)
    assert.equal(await readFile(file, 'utf8'), raw)
    const bad = structuredClone(scores)
    bad.examples.at(-1).output = 'private-holdout'
    const invalid = join(dir, 'invalid.json')
    await writeFile(invalid, JSON.stringify(bad))
    await assert.rejects(cli('synthesize', invalid, '--out', join(dir, 'rejected.json')), (e) => {
      assert.match(e.stderr, /SYNTHESIS_VALIDATION_FAILED/)
      assert.doesNotMatch(e.stderr + e.stdout, /private-holdout/)
      return true
    })
    assert.deepEqual((await readdir(dir)).sort(), ['invalid.json', 'scores.json', 'tools'])
  },
)
