import assert from 'node:assert/strict'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Command } from 'commander'
import { commands, using } from '../walkthrough/support.mjs'
import { flags, authorize, checkScope, teachJsdoc, jsdocTrial } from './kit.mjs'

const opts = new Command().requiredOption('--out <new-folder>').option('--installed').parse().opts()
const directory = resolve(opts.out)
await mkdir(dirname(directory), { recursive: true, mode: 0o700 })
await mkdir(directory, { mode: 0o700 })
const root = await realpath(directory)
const { run, read, save } = commands(root, opts.installed)
const catalog = ['--tools', 'tools']
const reviewed = []
const rejected = []
async function negativeLessons(file, digest, first) {
  // Each refusal must happen before publishing any capability.
  const lesson = { version: 1, tools: [first] }
  const altered = structuredClone(lesson)
  altered.tools[0].checks[0].expected = 'incorrect'
  await save('incorrect.json', altered)
  await save('single.json', lesson)
  const stale = (digest.startsWith('0') ? '1' : '0') + digest.slice(1)
  for (const [error, pin, plan, method] of [
    ['JSDOC_CHANGED', stale, 'single.json', 'pluralize'],
    ['JSDOC_APPROVAL', digest, 'single.json', 'singularize'],
    ['JSDOC_HOLDOUT_FAILED', digest, 'incorrect.json', 'pluralize'],
  ]) {
    await assert.rejects(
      run(
        'learn-jsdoc',
        file,
        '--plan',
        plan,
        '--pin',
        pin,
        '--allow-export',
        method,
        '--confirm-jsdoc',
        '--tools',
        'refused',
      ),
      new RegExp(error),
    )
    await assert.rejects(lstat(join(root, 'refused', first.name + '.json')), { code: 'ENOENT' })
    rejected.push(error)
  }
}

async function verifyProfile(record) {
  const entry = operations.get(record.name)
  const { name } = entry
  const cfg = await read('profiles/' + record.file)
  const service = cfg.mcpServers['a2m_' + name]
  checkScope(service, [entry], record.pin)
  const [input, expected] = jsdocTrial(entry)
  return using(service, async ({ client, call }) => {
    const { tools } = await client.listTools()
    assert.deepEqual(
      tools.map((t) => t.name),
      [name],
    )
    assert.equal(tools[0].annotations.readOnlyHint, true)
    const output = await call(name, input)
    assert.deepEqual(output, expected, name)
    return { name, input, output }
  })
}

const { operations, totals } = await teachJsdoc(root, run, save, negativeLessons)
const all = [...operations.values()]
const profile = await run('export-profiles', ...catalog, ...authorize(all), '--out', 'profiles')
assert.equal(profile.total, all.length)
const { records } = await read('profiles/index.json')
assert.deepEqual(records.map((r) => r.name).sort(), [...operations.keys()].sort())
for (let i = 0; i < records.length; i += 3) {
  const page = await Promise.all(records.slice(i, i + 3).map(verifyProfile))
  reviewed.push(...page)
}
await save('trials.json', reviewed)

const selected = ['js_kebab_case', 'js_pluralize'].map((name) => operations.get(name))
const only = flags(
  '--only',
  selected.map((e) => e.name),
)
const grants = authorize(selected)
for (const [label, permission] of [
  [
    'missing-file',
    flags(
      '--allow-export',
      selected.map((e) => e.method),
    ),
  ],
  [
    'missing-export',
    flags(
      '--allow-jsdoc',
      selected.map((e) => e.file),
    ),
  ],
]) {
  await assert.rejects(
    run('config', ...catalog, ...only, ...permission),
    /Each --only must refer to a learned tool with all required grants/,
  )
  rejected.push(label)
}
const task = JSON.parse(await readFile(new URL('./project.json', import.meta.url), 'utf8'))
const generate = (file, out) =>
  run('generate', file, '--out', out, '--confirm-samples', ...catalog, ...only, ...grants)
const ambiguous = {
  ...task,
  examples: [
    task.examples[1],
    { input: { label: 'Customer Note' }, output: { slug: 'customer-notes' } },
    { input: { label: '__MeetingRoom__' }, output: { slug: 'meeting-rooms' } },
  ],
}
// A distinguishing example cannot rescue the search when it is held out.
await save('ambiguous.json', ambiguous)
await assert.rejects(generate('ambiguous.json', 'unresolved'), /GENERATE_AMBIGUOUS/)
rejected.push('ambiguous-order')
await save('project.json', task)
const report = await generate('project.json', 'bundle')
assert.deepEqual(
  report.plan.steps.map((s) => s.tool),
  selected.map((e) => e.name),
)
assert.deepEqual(
  report.plan.steps.map((s) => s.args),
  [{ arg1: 'input.label' }, { arg1: 'js_kebab_case.result' }],
)
assert.equal(report.verification.passed, 3)
await save('generated.json', report)
const config = (await read('bundle/mcp.json')).mcpServers.any2mcp
checkScope(config, selected, report.pin)
const verified = []
async function probe(call, label, expected) {
  const output = await call(task.name, { label })
  assert.deepEqual(output, { slug: expected })
  verified.push({ label, ...output })
}
await using(config, async ({ client, call, request }) => {
  assert.deepEqual(
    (await client.listTools()).tools.map((t) => t.name),
    [task.name],
  )
  await probe(call, '--OrderEntry--', 'order-entries')
  async function refuse(label, name, input) {
    const result = await request(name, input)
    assert.equal(result.isError, true, label)
    assert.equal(result.structuredContent, undefined)
    rejected.push(label)
  }
  await refuse('internal-tool', 'js_pluralize', { arg1: 'entry' })
  await refuse('extra-field', task.name, { label: 'OrderEntry', export: 'titleize' })
  // Touch only the private copy. Restore it before restarting the server.
  const file = selected[1].file
  const original = await readFile(file)
  try {
    await writeFile(file, Buffer.concat([original, Buffer.from('\n// reviewed local change\n')]))
    await refuse('changed-library', task.name, { label: '--OrderEntry--' })
  } finally {
    await writeFile(file, original)
  }
})
await using(config, async ({ call }) => probe(call, 'TeamReport', 'team-reports'))
const refresh = await run(
  'refresh',
  'project.json',
  '--bundle',
  'bundle',
  '--pin',
  report.pin,
  '--confirm-samples',
  ...grants,
)
assert.equal(refresh.status, 'healthy')
await save('refresh.json', refresh)
const checks = {
  libraries: totals,
  profiles: profile.total,
  verifiedProfiles: reviewed.length,
  pin: profile.pin,
  steps: report.plan.steps.map((s) => s.tool),
  verified,
  rejected,
  refresh: refresh.status,
}
await save('checks.json', checks)
console.log(JSON.stringify(checks, null, 2))
