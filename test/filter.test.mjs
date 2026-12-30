import test from 'node:test'
import assert from 'node:assert/strict'
import { access, appendFile, chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { draftFilter } from '../dist/filter/draft.js'
import { parseHelp } from '../dist/help/index.js'
import { learnFilter, runFilter } from '../dist/filter/index.js'
import { loadProfile, bindings } from '../dist/filter/profile.js'
import { learned, loadTools, saveTool } from '../dist/capability.js'
import { authorizedTools, catalog } from '../dist/catalog.js'
import { call, withClient } from '../dist/client.js'
import { discoverDemo } from '../examples/discover.mjs'

const cli = async (...args) =>
  JSON.parse((await promisify(execFile)(process.execPath, ['dist/cli.js', ...args])).stdout)
const sample = JSON.parse(await readFile('examples/filter/indent.json', 'utf8'))
const profile = 'examples/filter/prettier.json'
const opts = { skip: process.platform === 'win32', timeout: 60000 }
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-filter-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('absolute paths in usage headings become names, never retained paths or usage from prose', () => {
  const r = parseHelp(
    'jq',
    'Usage: /local/example/bin/jq [options]\n\nThis prose is not a signature.\nCommand options:\n --sort-keys',
  )
  assert.deepEqual(r.command, { name: 'jq', line: 1 })
  assert.doesNotMatch(JSON.stringify(r), /local\/example/)
  assert.equal(parseHelp('fake', 'Usage: /bad/../fake\n\nfake does work').command, null)
})
test(
  'filter learns from real Prettier help, requires an independent grant and discloses no sample data',
  opts,
  async (t) => {
    const dir = await setup(t)
    const files = join(dir, 'tools')
    const command = [
      'learn-filter',
      profile,
      '--name',
      'format_data',
      '--examples',
      'examples/filter/indent.json',
      '--tools',
      files,
    ]
    await assert.rejects(cli(...command), /confirm-filter/)
    const report = await cli(...command, '--confirm-filter')
    assert.deepEqual([report.candidates, report.training, report.heldOut], [4, 2, 1])
    assert.deepEqual(
      report.selected.slice(-2).map((x) => x.value),
      ['json-stringify', '4'],
    )
    const tools = await loadTools(files)
    const [cap] = tools
    assert.equal(cap.evidence.source, 'observed-filter')
    assert.doesNotMatch(
      JSON.stringify(cap),
      /上海|node_modules|release|file:|programPath|labels|items/,
    )
    const basic = { allowOrigin: [], allowWrite: [] }
    assert.deepEqual(authorizedTools(tools, basic), [])
    assert.deepEqual(authorizedTools(tools, basic, await bindings([profile])), tools)
    assert.equal(catalog(tools, 'filter').tools[0].profileDigest, cap.contract.profileDigest)
    const config = await cli(
      'config',
      '--tools',
      files,
      '--allow-filter',
      profile,
      '--only',
      'format_data',
    )
    assert.ok(config.mcpServers.any2mcp.args.includes(resolve(profile)))
    await withClient(files, { ...basic, allowFilter: [profile] }, async (c) => {
      const list = await c.listTools()
      assert.deepEqual(
        list.tools.map((t) => t.name),
        ['format_data'],
      )
      assert.deepEqual(list.tools[0].inputSchema.required, ['text'])
      for (const input of [{ a: ['雪', '花'] }, [24, false, null], { value: '--write' }]) {
        assert.deepEqual(await call(c, 'format_data', { text: JSON.stringify(input) }), {
          text: JSON.stringify(input, null, 4) + '\n',
        })
      }
      await assert.rejects(call(c, 'format_data', { text: '{}', command: '--other' }))
      await assert.rejects(
        call(c, 'format_data', { text: 'not private JSON' }),
        (e) => /FILTER_FAILED/.test(e.message) && !e.message.includes('private'),
      )
    })
    const grant = await loadProfile(profile)
    const changed = structuredClone(cap.contract)
    changed.selected.at(-1).value = '8'
    await assert.rejects(runFilter(grant, changed, { text: '{}' }), /FILTER_CHANGED/)
    await assert.rejects(runFilter(grant, cap.contract, { text: '{}', flag: '-x' }))
  },
)

test(
  'a trusted, previously unknown text filter needs no adapter and rejects ambiguity or drift',
  opts,
  async (t) => {
    const dir = await setup(t)
    const binary = join(dir, 'casebox')
    const executable = `#!/usr/bin/env node
const { readFileSync }=require('node:fs')
if(process.argv[2]==='--help') console.log('Usage: casebox [options]\\nOptions:\\n  --style <upper|lower>  format a line')
else {
  const data=readFileSync(0,'utf8')
  process.stdout.write(process.argv[3]==='upper'?data.toUpperCase():data.toLowerCase())
}
`
    await writeFile(binary, executable)
    await chmod(binary, 0o700)
    const p = join(dir, 'case.json')
    const record = {
      version: 1,
      program: 'casebox',
      executable: 'casebox',
      options: [{ flag: '--style', values: ['upper', 'lower'] }],
    }
    const save = (cfg) => writeFile(p, JSON.stringify(cfg))
    const rows = [
      { input: 'Test', output: 'TEST' },
      { input: 'Fresh', output: 'FRESH' },
    ]
    await save(record)
    const tool = learned(await learnFilter(p, 'upper_words', rows))
    const grant = await loadProfile(p)
    assert.deepEqual(await runFilter(grant, tool.contract, { text: 'new Words' }), {
      text: 'NEW WORDS',
    })
    await assert.rejects(
      learnFilter(p, 'op', [{ input: '42', output: '42' }, rows[1]]),
      /FILTER_AMBIGUOUS/,
    )
    await assert.rejects(
      learnFilter(p, 'op', [{ input: 'Mixed', output: 'No match' }, rows[1]]),
      /FILTER_NO_MATCH/,
    )
    await assert.rejects(
      learnFilter(p, 'op', [rows[0], { input: 'fresh', output: 'private' }]),
      (e) => /HOLDOUT/.test(e.message) && !e.message.includes('private'),
    )
    await assert.rejects(learnFilter(p, 'op', [rows[0], rows[0]]), /FILTER_EXAMPLES/)
    const files = join(dir, 'tools')
    await saveTool(files, tool)
    const policy = { allowOrigin: [], allowWrite: [], allowFilter: [p], only: ['upper_words'] }
    await withClient(files, policy, async (c) => {
      assert.deepEqual(await call(c, 'upper_words', { text: '--style lower' }), {
        text: '--STYLE LOWER',
      })
      await appendFile(binary, '\n// upgraded\n')
      await assert.rejects(call(c, 'upper_words', { text: 'second' }), /FILTER_FAILED/)
    })
    assert.throws(() => authorizedTools([tool], policy, new Map()), /--only/)
    await assert.rejects(
      runFilter(await loadProfile(p), tool.contract, { text: 'next' }),
      /FILTER_UNAUTHORIZED/,
    )
    await writeFile(binary, executable)
    await save({ ...record, options: [{ flag: '--style', values: ['lower'] }] })
    const changed = await bindings([p])
    assert.throws(() => authorizedTools([tool], policy, changed), /--only/)
    await save({ ...record, options: [{ flag: '--style', values: ['reversed'] }] })
    await assert.rejects(learnFilter(p, 'op', rows), /FILTER_VALUE_UNSUPPORTED/)
    for (const options of [
      [{ flag: '--write', values: [true] }],
      [{ flag: '--style', values: ['?'] }],
      [{ flag: '--style', values: ['a', 'a'] }],
      Array.from({ length: 6 }, (_, i) => ({ flag: '--style-' + i, values: [true, false] })),
    ]) {
      await save({ ...record, options })
      await assert.rejects(loadProfile(p), /FILTER_PROFILE/)
    }
  },
)
test(
  'boolean flag search against installed jq without any predefined operation',
  opts,
  async (t) => {
    if (
      !(await access('/usr/bin/jq').then(
        () => true,
        () => false,
      ))
    )
      return t.skip('jq unavailable at example location')
    const file = 'examples/filter/jq.json'
    const rows = JSON.parse(await readFile('examples/filter/compact.json', 'utf8'))
    const tool = await learnFilter(file, 'sort_compact_objects', rows)
    assert.deepEqual(
      tool.contract.selected.map((item) => item.value),
      [true, true],
    )
    assert.deepEqual(
      await runFilter(await loadProfile(file), tool.contract, { text: '{"z":2,"k":4}' }),
      { text: '{"k":4,"z":2}\n' },
    )
  },
)
test(
  'MCP workflow combines newly learned cross-page search with the learned filter',
  opts,
  async () => {
    const demo = await discoverDemo()
    assert.deepEqual(demo.matchedRows, [1, 3, 0])
  },
)

test('offline draft never opens the named program, ignores holdout content and omits unsupported options', async (t) => {
  const root = await setup(t)
  const mock = join(root, 'books')
  const help =
    'Usage: books [OPTIONS]\nOptions:\n  --case <upper|lower>  case conversion\n  --write  edit in place\n  --token KEY  not part of formatting'
  const rows = [
    { input: 'note', output: 'NOTE' },
    { input: 'data', output: 'DATA' },
  ]
  const result = draftFilter(mock, help, rows)
  assert.equal(result.review.executed, false)
  assert.equal(result.review.candidates, 2)
  assert.deepEqual(result.draft.options, [{ flag: '--case', values: ['upper', 'lower'] }])
  assert.doesNotMatch(JSON.stringify(result), /NOTE|DATA|--write|--token/)
  const altered = [rows[0], { input: 'test', output: 'other\ntext' }]
  assert.deepEqual(draftFilter(mock, help, altered), result)
  assert.throws(
    () => draftFilter(mock, 'Usage: another\nOptions:\n  --upper   convert', rows),
    /MISMATCH/,
  )
  assert.throws(
    () => draftFilter(mock, 'Usage: books\nOptions:\n  --write   edit', rows),
    /NO_DRAFT/,
  )
  const src = join(root, 'usage.txt'),
    examples = join(root, 'rows.json'),
    out = join(root, 'draft.json')
  await writeFile(src, help)
  await writeFile(examples, JSON.stringify(rows))
  const args = ['draft-filter', src, '--executable', mock, '--examples', examples, '--out', out]
  assert.equal((await cli(...args)).executed, false)
  assert.deepEqual(JSON.parse(await readFile(out)), result.draft)
  await assert.rejects(cli(...args), /EEXIST/)
})
