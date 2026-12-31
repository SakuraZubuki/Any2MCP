import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Command } from 'commander'
import { commands, using } from '../walkthrough/support.mjs'
import {
  task,
  local,
  standard,
  plans,
  calculator,
  calendar,
  methods,
  examples,
  checks,
  request,
  rules,
} from './task.mjs'

const opts = new Command().requiredOption('--out <new-folder>').option('--installed').parse().opts()
const directory = resolve(opts.out)
await mkdir(dirname(directory), { recursive: true, mode: 0o700 })
await mkdir(directory, { mode: 0o700 })
const root = await realpath(directory)
const { run, save, read } = commands(root, opts.installed)
for (const file of [local, plans, 'desk.json', 'calendar.json'])
  await copyFile(new URL(file, import.meta.url), join(root, file), constants.COPYFILE_EXCL)
const snapshot = createHash('sha256')
  .update(await readFile(join(root, plans)))
  .digest('hex')
const flags = (flag, items) => items.flatMap((item) => [flag, item])
const tools = ['--tools', 'tools']
const rejected = []
const verified = []
const hashes = /^[a-f0-9]{64}$/

// Static inspection does not grant permission to execute any method.
async function inspect(source, file) {
  const view = await run('inspect-python', source)
  assert.equal(view.authorization, 'none')
  for (const key of ['sourceDigest', 'programDigest', 'bridgeDigest'])
    assert.match(view[key], hashes)
  await save(file, view)
  return view
}
const desk = await inspect(local, 'desk-preview.json')
const dates = await inspect(standard, 'calendar-preview.json')
assert.deepEqual(desk.methods.map((m) => m.name).sort(), [...methods].sort())
assert.ok(dates.methods.some((m) => m.name === 'monthrange'))
assert.equal(desk.programDigest, dates.programDigest)

const learn = (source, view, choices, lesson, name) =>
  run(
    'learn-python',
    source,
    ...flags('--candidate', choices),
    '--expect-source',
    view.sourceDigest,
    '--confirm-python',
    '--examples',
    lesson,
    '--name',
    name,
    ...tools,
  )
async function refuseLearn(label, code, lesson) {
  await assert.rejects(
    learn(local, desk, methods, lesson, label),
    (e) => e.code === 1 && e.stderr.trim() === code,
  )
  await assert.rejects(lstat(join(root, 'tools', label + '.json')), { code: 'ENOENT' })
  rejected.push(label)
}

// When only two exact divisions are available, nearest and floor agree.
// Case 3 distinguishes them but is unavailable to search while held out.
const samples = await read('desk.json')
await save('ambiguous.json', samples.slice(0, 3))
await refuseLearn('ambiguous', 'PYTHON_AMBIGUOUS', 'ambiguous.json')
const wrong = structuredClone(samples)
wrong.at(-1).output.debit = '39723'
await save('wrong.json', wrong)
await refuseLearn('wrong_holdout', 'PYTHON_HOLDOUT', 'wrong.json')

const allocation = await learn(local, desk, methods, 'desk.json', calculator)
const month = await learn(standard, dates, ['monthrange'], 'calendar.json', calendar)
function checkBinding(report, view, tool, method, parameters, fields) {
  assert.equal(report.authorization, 'none')
  assert.equal(report.name, tool)
  assert.equal(report.method, method)
  assert.equal(report.sourceDigest, view.sourceDigest)
  assert.match(report.fingerprint, hashes)
  assert.deepEqual([report.training, report.heldOut, report.replayed], [3, 1, 1])
  assert.deepEqual(
    report.parameters.map((p) => [p.name, p.alias, p.type]),
    parameters.map(([k, v]) => [k, v, 'int']),
  )
  assert.deepEqual(
    report.fields.map((f) => [f.key, f.alias, f.type]),
    fields.map(([k, v]) => [k, v, 'int']),
  )
}
checkBinding(
  allocation,
  desk,
  calculator,
  'prorate',
  [
    ['monthly', 'rate'],
    ['days', 'cycle'],
    ['start', 'activated'],
  ],
  [
    ['due', 'debit'],
    ['count', 'served'],
  ],
)
checkBinding(
  month,
  dates,
  calendar,
  'monthrange',
  [
    ['year', 'vintage'],
    ['month', 'period'],
  ],
  [['1', 'span']],
)
assert.equal(allocation.candidates, 18)
assert.equal(month.candidates, 2)
for (const [report, view] of [
  [allocation, desk],
  [month, dates],
]) {
  const { contract } = await read('tools/' + report.name + '.json')
  for (const key of ['sourceDigest', 'programDigest', 'bridgeDigest', 'version'])
    assert.equal(contract[key], view[key])
  assert.deepEqual(contract.hints, [])
}

const grants = (source, name) => ['--allow-python', source, '--allow-function', name]
const localGrants = grants(local, calculator),
  calendarGrants = grants(standard, calendar)
const approved = [...localGrants, ...calendarGrants, '--allow-dataset', plans, '--confirm-samples']
async function invoke(name, input, scope) {
  return run('call', name, JSON.stringify(input), ...tools, ...scope, '--only', name)
}
assert.deepEqual(await invoke(calendar, { period: '2', vintage: '2000' }, calendarGrants), {
  span: '29',
})
assert.deepEqual(
  await invoke(calculator, { activated: '1', cycle: '31', rate: '87700' }, localGrants),
  { debit: '87700', served: '31' },
)

await save('request.json', request(snapshot))
const preview = await run('preview-discovery', 'request.json', ...tools)
assert.deepEqual(
  preview.sources.map((s) => s.snapshot ?? s.fingerprint),
  [allocation.fingerprint, snapshot, month.fingerprint],
)
await save('preview.json', preview)
await save('policy.json', { ...preview.policy, rules })
const discover = [
  'discover',
  'request.json',
  ...tools,
  ...flags('--only', [calendar, calculator]),
  '--flow-policy',
  'policy.json',
  '--keep-examples',
]
for (const [label, value] of [
  ['no-module', local],
  ['no-calendar', standard],
  ['no-calculation', calculator],
  ['no-month-size', calendar],
]) {
  const grants = approved.slice()
  grants.splice(grants.indexOf(value) - 1, 2)
  await assert.rejects(
    run(...discover, ...grants, '--out', label),
    (e) =>
      e.code === 1 &&
      e.stderr.includes('Each --only must refer to a learned tool with all required grants'),
  )
  await assert.rejects(lstat(join(root, label)), { code: 'ENOENT' })
  rejected.push(label)
}

// The locker-only projection is allowed to compute, but cannot explain
// the same examples. Never publish a graph that would need the denied rate.
const locker = discover.slice()
locker[locker.indexOf('policy.json')] = 'locker-only.json'
await save('locker-only.json', { ...preview.policy, rules: rules.filter((r) => r.field !== 2) })
await assert.rejects(
  run(...locker, ...approved, '--out', 'no-desk-rate'),
  (e) => e.code === 1 && e.stderr.trim() === 'DISCOVER_NO_MATCH',
)
await assert.rejects(lstat(join(root, 'no-desk-rate')), { code: 'ENOENT' })
rejected.push('no-desk-rate')

const report = await run(...discover, ...approved, '--out', 'bundle')
assert.equal(report.status, 'published')
assert.equal(report.mode, 'team')
assert.equal(report.verification.passed, examples.length)
const { graph, flow, training, sourceHoldout, taskHoldout } = report.discovery
assert.deepEqual([training, sourceHoldout, taskHoldout], [3, 1, 1])
assert.equal(flow.scope, preview.scope)
assert.equal(flow.rules, rules.length)
assert.ok(flow.filtered > 0)
assert.equal(graph.steps.length, 3)
const compute = graph.steps.find((s) => s.source === 1)
const lookup = graph.steps.find((s) => s.source === 2)
const duration = graph.steps.find((s) => s.source === 3)
assert.equal(compute.tool, calculator)
assert.equal(duration.tool, calendar)
assert.equal(lookup.snapshot, snapshot)
assert.deepEqual(lookup.args, { key: 'input.plan' })
assert.deepEqual(
  lookup.fields.map((f) => [f.key, f.column]),
  [[1, 2]],
)
assert.deepEqual(duration.args, { vintage: 'input.year', period: 'input.month' })
assert.deepEqual(compute.args, {
  activated: 'input.day',
  rate: lookup.id + '.' + lookup.fields[0].alias,
  cycle: duration.id + '.span',
})
assert.deepEqual(graph.outputs, { cents: compute.id + '.debit', days: compute.id + '.served' })
const roles = Object.values(report.roles)
assert.equal(roles.length, 3)
for (const step of graph.steps) {
  const role = roles.find((r) => r.tools.includes(step.tool))
  assert.deepEqual(role.tools, [step.tool])
  assert.deepEqual([...role.receives].sort(), Object.values(step.args).sort())
}
const projectFile = 'bundle/evidence/project.json'
const project = await read(projectFile)
for (const [slot, ref] of Object.entries(compute.args))
  assert.deepEqual(project.bindings.arguments[calculator][slot], [ref])

const config = (await read('bundle/mcp.json')).mcpServers.any2mcp
const values = (flag) =>
  config.args.flatMap((v, i) => (v === flag ? [config.args[i + 1]] : [])).sort()
assert.deepEqual(values('--allow-python'), [join(root, local), standard].sort())
assert.deepEqual(values('--allow-function'), [calculator, calendar].sort())
assert.deepEqual(values('--allow-dataset'), [join(root, plans)])
assert.deepEqual(values('--only'), [calculator, calendar, lookup.tool].sort())
assert.deepEqual(values('--pin'), [report.pin])
assert.ok(
  config.args.every(
    (v) =>
      !v.startsWith('--allow-') ||
      ['--allow-python', '--allow-function', '--allow-dataset'].includes(v),
  ),
)

async function published(client) {
  const { tools } = await client.listTools()
  assert.deepEqual(
    tools.map((t) => t.name),
    [task],
  )
  assert.equal(tools[0].annotations.readOnlyHint, true)
  assert.deepEqual(Object.keys(tools[0].inputSchema.properties).sort(), [
    'day',
    'month',
    'plan',
    'year',
  ])
  assert.deepEqual(Object.keys(tools[0].outputSchema.properties).sort(), ['cents', 'days'])
}
async function verify(call, { input, output }) {
  const actual = await call(task, input)
  assert.deepEqual(actual, output)
  verified.push({ input, output: actual })
}
async function refuse(request, label, name, input) {
  const result = await request(name, input)
  assert.equal(result.isError, true)
  assert.equal(result.structuredContent, undefined)
  rejected.push(label)
}
await using(config, async ({ client, call, request }) => {
  await published(client)
  for (const pair of checks.slice(0, 2)) await verify(call, pair)
  const { input } = checks[0]
  await refuse(request, 'non-leap-day', task, { ...input, day: '29' })
  await refuse(request, 'invalid-month', task, { ...input, month: '13' })
  await refuse(request, 'unknown-plan', task, { ...input, plan: 'S-00' })
  await refuse(request, 'extra-field', task, { ...input, rate: '10' })
  await refuse(request, 'internal-tool', calculator, samples[0].input)

  // Change only our copied, trusted example. The new code remains valid
  // Python but changes how the first day is counted.
  const file = join(root, local)
  const original = await readFile(file, 'utf8')
  const edited = original.replace('count = days - start + 1', 'count = days - start')
  assert.notEqual(original, edited)
  try {
    await writeFile(file, edited)
    await refuse(request, 'changed-module', task, input)
    await refuseLearn('stale_preview', 'PYTHON_CHANGED', 'desk.json')
  } finally {
    await writeFile(file, original)
  }
  assert.equal(await readFile(file, 'utf8'), original)
})

await using((await read('bundle/mcp.json')).mcpServers.any2mcp, async ({ client, call }) => {
  await published(client)
  assert.deepEqual(await call(task, checks[0].input), checks[0].output)
  for (const pair of checks.slice(2)) await verify(call, pair)
})
const refresh = await run(
  'refresh',
  projectFile,
  '--bundle',
  'bundle',
  '--pin',
  report.pin,
  ...approved,
)
assert.equal(refresh.status, 'healthy')
await save('refresh.json', refresh)
const summary = {
  status: report.status,
  name: task,
  mode: report.mode,
  pin: report.pin,
  python: desk.version,
  learned: [allocation, month].map(({ file, authorization, ...proof }) => proof),
  roles: report.roles,
  flow,
  graph,
  verification: report.verification,
  verified,
  rejected,
  restarted: true,
  refresh: refresh.status,
}
await save('checks.json', summary)
console.log(JSON.stringify(summary, null, 2))
