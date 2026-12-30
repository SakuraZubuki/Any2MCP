import assert from 'node:assert/strict'
import { Command } from 'commander'
import { realpath } from 'node:fs/promises'
import { commands, using } from '../walkthrough/support.mjs'

const opts = new Command()
  .requiredOption(
    '--library <directory>',
    'a trusted local library with ICU and VS Code language operations',
  )
  .option('--installed', 'use the trusted npm installation in the current project')
  .parse()
  .opts()
const root = await realpath(opts.library)
const { save, read, run } = commands(root, opts.installed)
// Rebuild the study environment with only two approved provider families.
// This demonstration does not execute a saved command from the library.
const studio = await run(
  'studio-config',
  '--tools',
  'tools',
  '--workspace',
  'tasks',
  '--allow-icu',
  '--allow-lsp',
  'json',
  '--confirm-samples',
)
const format = (title) => JSON.stringify({ title }, null, 2)
const pair = ([name, numeric]) => ({
  input: { document: JSON.stringify({ title: name }) },
  output: { formatted: format(numeric) },
})
const typed = (name, accented, numeric) => ({
  ...pair([name, numeric]),
  via: [format(name), format(accented)],
})
const lesson = {
  name: 'romanize_label',
  maxSteps: 3,
  maxCalls: 512,
  examples: [
    typed('北京', 'běi jīng', 'bei3 jing1'),
    typed('上海', 'shàng hǎi', 'shang4 hai3'),
    pair(['南京', 'nan2 jing1']),
  ],
}
// A reviewed reference for this small geographic vocabulary. Generic
// transliteration can choose an incorrect reading for polyphonic characters.
const samples = [
  ['广州', 'guang3 zhou1'],
  ['吉林', 'ji2 lin2'],
  ['天津', 'tian1 jin1'],
  ['辽宁', 'liao2 ning2'],
  ['武汉', 'wu3 han4'],
  ['南宁', 'nan2 ning2'],
  ['深圳', 'shen1 zhen4'],
  ['大连', 'da4 lian2'],
  ['安徽', 'an1 hui1'],
  ['苏州', 'su1 zhou1'],
  ['昆明', 'kun1 ming2'],
  ['沈阳', 'shen3 yang2'],
  ['成都', 'cheng2 du1'],
  ['长沙', 'chang2 sha1'],
].map(pair)
const evidence = await using(studio.mcpServers.any2mcp_studio, async ({ call }) => {
  const catalog = await call('a2m_catalog', {})
  assert.ok(catalog.tools.every((t) => ['lsp', 'icu'].includes(t.provider)))
  const task = await call('a2m_learn', lesson)
  assert.deepEqual(
    task.plan.steps.map((s) => s.tool),
    ['lsp_json_format', 'icu_han_latin', 'icu_pinyin_numeric'],
  )
  assert.equal(task.verification.passed, 3)
  const { verification } = await call('a2m_check', {
    name: task.name,
    pin: task.pin,
    examples: samples,
  })
  assert.equal(verification.summary.total, samples.length)
  return { approved: catalog.approved, task, verification }
})
const cfg = (await read('tasks/' + evidence.task.config)).mcpServers.any2mcp
assert.equal(cfg.args.includes('--allow-peer'), false)
assert.equal(cfg.args.includes('--allow-dataset'), false)
const observations = await using(cfg, async ({ client, call }) => {
  assert.deepEqual(
    (await client.listTools()).tools.map((x) => x.name),
    [lesson.name],
  )
  const rows = []
  for (const { input, output } of samples) {
    const actual = await call(lesson.name, input)
    const match = actual.formatted === output.formatted
    rows.push({ input, expected: output, actual, match })
  }
  return rows
})
const differences = observations.filter((r) => !r.match)
assert.ok(observations.slice(0, 12).every((row) => row.match))
assert.equal(evidence.verification.summary.failed, differences.length)
assert.equal(evidence.verification.summary.passed, samples.length - differences.length)
await save('names.json', { lesson, ...evidence, observations })
console.log(
  JSON.stringify(
    {
      approved: evidence.approved,
      learned: lesson.name,
      total: samples.length,
      disagreements: differences.map((v) => JSON.parse(v.input.document).title),
      verification: evidence.verification.summary,
    },
    null,
    2,
  ),
)
