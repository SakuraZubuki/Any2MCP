import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { digest } from '../dist/app-kit/contract.js'
import { collection, combineLists } from '../dist/app-kit/collection.js'
import { derive, validateRecipe } from '../dist/app-kit/recording.js'
import { readScope } from '../dist/app-kit/scope.js'
import { openService, plan, publish, record, snapshot } from '../dist/app-kit/workspace.js'
import { execute, review } from '../dist/app-kit/execute.js'

const inputs = [
  { shelf: 'Red', item: 'First' },
  { shelf: 'Blue', item: 'Second' },
  { shelf: 'Red', item: 'Third' },
]
function recipe(executable = process.execPath) {
  return {
    app: 'Shelves',
    revision: '1',
    executable,
    read: ['list', { scope: 'shelf' }],
    format: 'lines',
    action: {
      id: 'store',
      description: 'Store one item',
      fields: { shelf: 'text', item: 'text' },
      allowed: { shelf: ['Red', 'Blue'] },
    },
    examples: inputs.map((args) => ({ args, argv: ['put', args.shelf, args.item] })),
    lookup: { name: 'find_item', description: 'View shelf contents', fields: ['item', 'shelf'] },
  }
}

test('a list selector resolves to fixed reviewed queries only', () => {
  const r = recipe()
  const scope = readScope(validateRecipe(r))
  assert.deepEqual(scope.reads, [
    { value: 'Red', argv: ['list', 'Red'] },
    { value: 'Blue', argv: ['list', 'Blue'] },
  ])
  for (const read of [
    [{ scope: 'shelf' }, 'list'],
    ['list', { scope: 'shelf' }, { scope: 'item' }],
    ['list', { scope: 'item' }],
    ['list', { scope: 'shelf', column: 'value' }],
    ['list', { scope: 'shelf', prefix: '/' }],
    ['list', { scope: 'shelf', prefix: '--exec ' }],
  ])
    assert.throws(() => validateRecipe({ ...r, read }))
  for (const allowed of [
    {},
    { shelf: ['Red', 'Blue', 'NeverSeen'] },
    { shelf: ['Red', 'Blue', 'Red'] },
    { shelf: ['Red', 'Blue', '--admin'] },
  ]) {
    assert.throws(() => validateRecipe({ ...r, action: { ...r.action, allowed } }))
  }
  assert.throws(
    () => validateRecipe({ ...r, read: ['put', { scope: 'shelf' }, 'First'] }),
    /COMMAND/,
  )
  const parse = (s) => collection(r, Buffer.from(s))
  const merged = combineLists(r, scope, [parse('Same\nOne'), parse('Same')])
  assert.equal(merged.size, 3)
  assert.deepEqual(
    [...merged.values()].map((x) => [x.scope, x.value]),
    [
      ['Red', 'Same'],
      ['Red', 'One'],
      ['Blue', 'Same'],
    ],
  )
  assert.throws(() => parse('Same\nSame'), /IDENTITY/)
  assert.throws(() => combineLists(r, scope, [parse('One')]), /SCOPE/)
  const max = parse(Array.from({ length: 1025 }, (_, i) => String(i)).join('\n'))
  assert.throws(() => combineLists(r, scope, [max, max]), /LIMIT/)
})

test('JSON membership is checked independently of the filter and IDs stay unique', () => {
  const r = validateRecipe({
    ...recipe(),
    format: 'json',
    idField: 'id',
    read: ['list', { scope: 'shelf', prefix: 'group.is:', column: 'group' }],
  })
  const scope = readScope(r)
  assert.deepEqual(scope.reads[0].argv, ['list', 'group.is:Red'])
  const parse = (id, group) => collection(r, Buffer.from(JSON.stringify([{ id, group }])))
  const red = parse(1, 'Red')
  assert.equal(combineLists(r, scope, [red, parse(2, 'Blue')]).size, 2)
  assert.throws(() => combineLists(r, scope, [red, parse(1, 'Blue')]), /IDENTITY/)
  for (const group of ['Blue.Archive', 'blue', 'Red', undefined])
    assert.throws(() => combineLists(r, scope, [red, parse(2, group)]), /SCOPE_COLUMN/)
  assert.throws(() => validateRecipe({ ...r, idField: 'group' }), /SCOPE/)
  assert.throws(
    () =>
      validateRecipe({
        ...r,
        edit: {
          name: 'move',
          description: 'Move',
          field: 'shelf',
          examples: r.examples.map((e) => ({
            value: 'Red',
            argv: ['edit', { recordId: true }, 'Red'],
          })),
        },
      }),
    /SCOPE/,
  )
})

// This test program always acknowledges a write. A deliberately wrong
// destination or an extra side effect is visible only through independent reads.
async function shelves() {
  const { existsSync, readFileSync, writeFileSync, appendFileSync } = await import('node:fs')
  const [op, shelf, item] = process.argv.slice(2)
  const all = existsSync('data') ? JSON.parse(readFileSync('data')) : { Red: [], Blue: [] }
  if (op === 'list') return process.stdout.write(all[shelf].join('\n'))
  if (op !== 'put') process.exit(2)
  appendFileSync('attempts', item + '\n')
  all[item === 'Wrong' ? 'Blue' : shelf].push(item)
  if (item === 'Both') all.Blue.push('Extra')
  writeFileSync('data', JSON.stringify(all))
  console.log('OK')
}
test(
  'a narrow service cannot change its destination or retry a wrong-list write',
  { skip: process.platform === 'win32' },
  async (t) => {
    const folder = await realpath(await mkdtemp(join(tmpdir(), 'any2mcp-shelves-')))
    t.after(() => rm(folder, { recursive: true, force: true }))
    const binary = join(folder, 'shelves.mjs')
    await writeFile(binary, '#!' + process.execPath + '\nawait (' + shelves.toString() + ')()\n', {
      mode: 0o755,
    })
    const source = join(folder, 'recipe.json')
    await writeFile(source, JSON.stringify(recipe(binary)))
    const root = join(folder, 'work')
    const { approval, scope } = await record(source, root, {})
    assert.deepEqual(
      scope.reads.map((x) => x.argv),
      [
        ['list', 'Red'],
        ['list', 'Blue'],
      ],
    )
    const opt = { approve: approval, confirmTrials: true, confirmLookup: true }
    const changed = recipe(binary)
    changed.action.allowed.shelf.reverse()
    await writeFile(source, JSON.stringify(changed))
    await assert.rejects(record(source, root, opt), /APPROVAL/)
    await writeFile(source, JSON.stringify(recipe(binary)))
    await record(source, root, opt)
    const s = await snapshot(root)
    const { record: data } = s.learned
    assert.deepEqual(
      data.trials.map((t) => t.partitions.map((d) => d.before !== d.after)),
      [
        [true, false],
        [false, true],
        [true, false],
      ],
    )
    for (const tamper of [
      (t) => delete t.partitions,
      (t) => t.partitions.reverse(),
      (t) => {
        t.partitions[1].after = digest('changed')
        t.after = digest(t.partitions.map((p) => p.after))
      },
    ]) {
      const copy = structuredClone(data)
      tamper(copy.trials.at(-1))
      assert.throws(() => derive(copy), /SCOPE_EVIDENCE/)
    }
    const fixed = (scopeValue) => ({
      tools: [
        {
          name: 'red_only',
          inputs: inputs.map(({ shelf, item }) => ({ where: shelf, label: item })),
          scopeValue,
        },
      ],
    })
    assert.throws(() => plan(s, fixed('Green')), /SCOPE_VALUE/)
    const { pin, plans } = await publish(s, fixed('Red'))
    assert.notEqual(pin, plan(s, fixed('Blue')).pin)
    assert.deepEqual(plans[0].params, { label: 'text' })
    assert.deepEqual(plans[0].bindings, { item: 'label' })
    assert.deepEqual(plans[0].fixed, { shelf: 'Red' })
    const service = await openService(root, pin)
    const run = (label, extra = {}) =>
      execute(service, 'red_only', { label, requestId: 'shelf-request-00-' + label, ...extra })
    await assert.rejects(run('One', { where: 'Blue' }))
    await assert.rejects(run('One', { shelf: 'Blue' }))
    for (const label of ['Wrong', 'Both']) {
      const { request } = await run(label)
      const grant = await review(root, request, true)
      assert.deepEqual(grant.scope, scope)
      assert.deepEqual(grant.write, ['put', 'Red', label])
      await assert.rejects(run(label), /OUTCOME_UNKNOWN/)
      await assert.rejects(run(label), /OUTCOME_UNKNOWN/)
    }
    const attempts = await readFile(join(root, 'state', 'attempts'), 'utf8')
    assert.deepEqual(attempts.trim().split('\n'), ['First', 'Second', 'Third', 'Wrong', 'Both'])
  },
)
