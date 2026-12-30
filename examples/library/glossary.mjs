import assert from 'node:assert/strict'
import { Command } from 'commander'
import { readFile, realpath } from 'node:fs/promises'
import { commands, using } from '../walkthrough/support.mjs'

const opts = new Command()
  .requiredOption(
    '--library <directory>',
    'trusted local library previously used in the names experiment',
  )
  .option('--installed', 'use a trusted installation in this project')
  .parse()
  .opts()
const root = await realpath(opts.library)
const { read, save, run } = commands(root, opts.installed)
const { observations } = await read('names.json')
const glossary = JSON.parse(await readFile(new URL('./cities.json', import.meta.url), 'utf8'))
const compact = (title) => JSON.stringify({ title })
const format = (title) => JSON.stringify({ title }, null, 2)
const pair = (name, expected) => ({
  input: { document: compact(name) },
  output: { formatted: format(expected) },
})
const typed = (name, expected) => ({
  ...pair(name, expected),
  via: [compact(glossary[name]), format(glossary[name])],
})
// The reference data has accented pronunciations only. It never reads
// predictions or expected numeric labels from a previous run.
await save(
  'terms.json',
  Object.entries(glossary).map(([city, pronunciation]) => ({
    id: compact(city),
    pronunciation: compact(pronunciation),
  })),
)
// Separate catalog: do not add a new file or grant to the original teaching service.
await run('learn-dataset', 'terms.json', '--name', 'gazetteer', '--tools', 'reference')
const supplied = ['icu_han_latin', 'icu_pinyin_numeric', 'lsp_json_format']
for (const name of supplied) {
  const tool = await read('tools/' + name + '.json')
  assert.equal(tool.name, name)
  await save('reference/' + name + '.json', tool)
}
const config = await run(
  'studio-config',
  '--tools',
  'reference',
  '--workspace',
  'reviewed',
  '--allow-icu',
  '--allow-lsp',
  'json',
  '--allow-dataset',
  'terms.json',
  '--confirm-samples',
)
const taskName = 'reviewed_label'
const base = [typed('北京', 'bei3 jing1'), typed('上海', 'shang4 hai3'), pair('南京', 'nan2 jing1')]
const lesson = {
  name: taskName,
  examples: [...base.slice(0, 2), typed('成都', 'cheng2 du1'), base.at(-1)],
}
const solution = await using(config.mcpServers.any2mcp_studio, async ({ call, request }) => {
  const tie = await request('a2m_learn', { name: taskName, examples: base })
  assert.equal(tie.content[0].text, 'GENERATE_AMBIGUOUS')
  const task = await call('a2m_learn', lesson)
  assert.deepEqual(
    task.plan.steps.map((s) => s.tool),
    ['gazetteer', 'lsp_json_format', 'icu_pinyin_numeric'],
  )
  assert.equal(task.verification.passed, 4)
  return task
})
const single = (await read('reviewed/' + solution.config)).mcpServers.any2mcp
assert.ok(!single.args.includes('icu_han_latin'))
const results = await using(single, async ({ client, request, call }) => {
  assert.deepEqual(
    (await client.listTools()).tools.map((t) => t.name),
    [taskName],
  )
  const cases = observations
    .map((r) => ({ input: r.input, output: r.expected }))
    .concat([pair('西安', 'xi1 an1'), pair('哈尔滨', 'ha1 er3 bin1')])
  const rows = []
  for (const { input, output } of cases) {
    const actual = await call(taskName, input)
    assert.deepEqual(actual, output)
    rows.push({ input, output: actual })
  }
  assert.equal((await request(taskName, { document: compact('杭州') })).isError, true)
  return rows
})
await save('glossary.json', { lesson, solution, results, unknownRefused: true })
console.log(
  JSON.stringify(
    {
      sourceEntries: Object.keys(glossary).length,
      initial: 'GENERATE_AMBIGUOUS',
      corrected: '成都',
      selected: solution.plan.steps.map((s) => s.tool),
      replayed: observations.length,
      extraInputs: results.length - observations.length,
      unknownRefused: true,
    },
    null,
    2,
  ),
)
