import assert from 'node:assert/strict'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Command } from 'commander'
import { commands, using } from '../walkthrough/support.mjs'
import { authorize, flags, teachJsdoc } from './kit.mjs'

const opts = new Command().requiredOption('--out <new-folder>').option('--installed').parse().opts()
const directory = resolve(opts.out)
await mkdir(dirname(directory), { recursive: true, mode: 0o700 })
await mkdir(directory, { mode: 0o700 })
const root = await realpath(directory)
const { run, read, save } = commands(root, opts.installed)
const { operations } = await teachJsdoc(root, run, save)
const csv =
  'item,noun,minimum,maximum\nA1,brush,1,6\nB2,box,2,7\nC3,book,3,9\nD4,category,1,4\nE5,child,1,8\n'
const file = join(root, 'limits.csv')
await writeFile(file, csv, { flag: 'wx', mode: 0o600 })
await run('learn-dataset', file, '--key', 'item', '--name', 'limits', '--tools', 'tools')
const methods = ['js_in_range_between', 'js_inflect', 'js_clamp']
const entries = methods.map((name) => operations.get(name))
const sources = [...methods, 'limits'].map((name) => ({ kind: 'catalog', name }))
// Share the item code only with the CSV lookup. The two numeric columns
// may be tried in either position. The word and the amount are separate.
const bounds = ['limits.value_2', 'limits.value_3']
const numeric = { arg1: ['input.amount'], arg2: bounds, arg3: bounds }
const task = {
  version: 1,
  name: 'packing_label',
  maxSteps: 3,
  maxCalls: 96,
  sources,
  bindings: {
    arguments: {
      limits: { key: ['input.item'] },
      js_in_range_between: numeric,
      js_clamp: numeric,
      js_inflect: {
        arg1: ['limits.value_1'],
        arg2: ['input.amount', 'js_clamp.result', 'js_in_range_between.result'],
      },
    },
    outputs: {
      count: ['js_clamp.result', 'js_in_range_between.result', ...bounds],
      word: ['js_inflect.result', 'limits.value_1'],
    },
  },
  examples: [
    { input: { item: 'A1', amount: '0' }, via: ['1', '1'], output: { count: '1', word: 'brush' } },
    { input: { item: 'B2', amount: '12' }, via: ['2', '7'], output: { count: '7', word: 'boxes' } },
    { input: { item: 'C3', amount: '5' }, output: { count: '5', word: 'books' } },
  ],
}
await save('task.json', task)
const report = await run(
  'generate',
  'task.json',
  '--tools',
  'tools',
  '--out',
  'bundle',
  '--confirm-samples',
  '--allow-dataset',
  file,
  ...authorize(entries),
  ...flags(
    '--only',
    sources.map((s) => s.name),
  ),
)
await save('generated.json', report)
const steps = report.plan.steps.map((s) => s.tool)
assert.deepEqual(steps, ['limits', 'js_clamp', 'js_inflect'])
assert.equal(report.verification.passed, 3)
assert.deepEqual(report.plan.steps[1].args, {
  arg1: 'input.amount',
  arg2: bounds[0],
  arg3: bounds[1],
})
assert.equal(report.plan.steps[2].args.arg2, 'js_clamp.result')
const config = (await read('bundle/mcp.json')).mcpServers.any2mcp
const values = (flag) => config.args.filter((v, i) => config.args[i - 1] === flag).sort()
assert.deepEqual(values('--only'), [...steps].sort())
assert.deepEqual(values('--allow-export'), ['clamp', 'inflect'])
assert.deepEqual(values('--allow-dataset'), [file])
assert.deepEqual(values('--allow-jsdoc'), [join(root, 'inflection.js'), join(root, 'lodash.js')])
const verified = []
async function probe(call, item, amount, count, word) {
  const input = { item, amount }
  const output = await call(task.name, input)
  assert.deepEqual(output, { count, word })
  verified.push({ input, output })
}
await using(config, async ({ client, call, request }) => {
  assert.deepEqual(
    (await client.listTools()).tools.map((t) => t.name),
    [task.name],
  )
  await probe(call, 'D4', '10', '4', 'categories')
  await probe(call, 'E5', '0', '1', 'child')
  for (const input of [
    { item: 'Z0', amount: '1' },
    { item: 'A1', amount: '01' },
  ]) {
    const response = await request(task.name, input)
    assert.ok(response.isError)
    assert.equal(response.structuredContent, undefined)
  }
  try {
    await writeFile(file, csv.replace('category,1,4', 'category,1,6'))
    const response = await request(task.name, { item: 'D4', amount: '10' })
    assert.ok(response.isError)
    assert.equal(response.structuredContent, undefined)
  } finally {
    await writeFile(file, csv)
  }
})
await using(config, async ({ call }) => probe(call, 'E5', '3', '3', 'children'))
const checks = {
  steps,
  verified,
  rejected: ['unknown-item', 'noncanonical-number', 'changed-csv'],
  exports: values('--allow-export'),
  calls: report.search.calls,
}
await save('checks.json', checks)
console.log(JSON.stringify(checks, null, 2))
