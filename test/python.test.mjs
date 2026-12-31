import { strict as assert } from 'node:assert'
import test from 'node:test'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, writeFile, readdir } from 'node:fs/promises'
import { commands, using } from '../examples/walkthrough/support.mjs'
import { hash, accepts, pythonContract } from '../dist/python/contract.js'
import { inspectPython } from '../dist/python/engine.js'
import {
  preparePython,
  reviewedSource,
  runPython,
  loadPythonSources,
  pythonHints,
} from '../dist/python/index.js'
import { planKit } from '../dist/python/kit.js'
import { inputDomain } from '../dist/generate/domains.js'
import { resolveGrants } from '../dist/grants.js'
import { catalog } from '../dist/catalog.js'
import { learned } from '../dist/capability.js'

const host = {
  skip:
    process.env.ANY2MCP_PYTHON_TEST !== '1' &&
    'set ANY2MCP_PYTHON_TEST=1 on an approved Python host',
}
const source =
  [
    'def needs(length: int, unit: int):',
    '    return {"pieces": (length+unit-1)//unit, "remaining": length%unit, "full":length//unit}',
    'def rounded(length: int, unit: int):',
    '    return (length+unit-1)//unit',
    'def floor_only(length: int, unit: int):',
    '    return length//unit',
    'def sum_pair(left: int, right:int):',
    '    return left+right',
    'def variable(amount:int):',
    '    if amount > 100:',
    '        return {"out": amount+1,"extra": 3}',
    '    return {"out":amount+1}',
    'def twice(amount:int):',
    '    return {"result":amount*2,"copy":amount*2}',
    'def unique(amount:int):',
    '    return amount*2',
    'def trial(amount:int):',
    '    return amount*2 if amount < 3 else amount*3',
  ].join('\n') + '\n'
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'a2m-python-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const file = join(root, 'paper.py')
  await writeFile(file, source, { mode: 0o600 })
  return { root, file, ...commands(root), snapshot: await inspectPython(file) }
}
const cases = [
  [17, 5, 4, 2],
  [46, 6, 8, 4],
  [73, 9, 9, 1],
].map(([length, unit, batches, spare]) => ({
  input: { batch: String(unit), total: String(length) },
  output: { boxes: String(batches), left: String(spare) },
}))
const linear = [1, 2, 3].map((n) => ({
  input: { size: String(n) },
  output: { result: String(n * 2) },
}))
const moduleInfo = {
  methods: [{ name: 'twice', line: 3, parameters: [{ name: 'amount', type: 'int' }] }],
}

test('wire domains preserve canonical scalar values and reject unrelated data', () => {
  for (const [type, yes, no] of [
    ['int', ['0', '999999', '-999999'], ['-0', '1.0', '1e4', ' 2', '1000000', '01']],
    [
      'float',
      ['0', '-0.01', '999999.123456'],
      ['0.', '-0', '-0.00', '1e6', 'NaN', 'Infinity', '.4', '01', '0.0000001'],
    ],
    ['bool', ['true', 'false'], ['TRUE', '0', 'yes']],
    ['str', ['False', '三', '007'], ['', '\0', '\ud800', 'a'.repeat(4097), '🤝'.repeat(2049)]],
  ]) {
    for (const v of yes) assert.ok(accepts(type, v))
    for (const v of no) assert.ok(!accepts(type, v))
  }
})
test('planning rejects malformed rows, unknown functions, hidden extra fields and inconsistent hints', () => {
  const prepare = (data, reviewed = ['twice'], bindings = []) =>
    preparePython(moduleInfo, 'double', data, reviewed, bindings)
  for (const rows of [
    [],
    linear.slice(1),
    [linear[0], ...linear],
    linear.map((r, i) => (i === 1 ? { ...r, foo: 'x' } : r)),
    linear.map((r, i) => (i ? { ...r, output: { item: '7' } } : r)),
  ])
    assert.throws(() => prepare(rows), /PYTHON_EXAMPLES/)
  assert.throws(() => prepare(linear.map((r) => ({ ...r, output: { key: '2' } }))), /NO_VARIATION/)
  assert.throws(() => prepare(linear, ['missing']), /PYTHON_CANDIDATE/)
  assert.throws(() => prepare(linear, ['twice', 'twice']))
  assert.throws(() => prepare(linear, ['twice'], ['size=value']), /PYTHON_BIND/)
  assert.throws(() => pythonHints(['left=unit', 'right=unit']), /PYTHON_BIND/)
  assert.throws(() => pythonHints(['left=unit=extra']), /PYTHON_BIND/)
})
test(
  'training ties between methods or projected fields are never resolved by the holdout',
  host,
  async (t) => {
    const { snapshot } = await setup(t)
    for (const names of [['twice'], ['unique', 'trial']])
      await assert.rejects(preparePython(snapshot, 'double', linear, names)(), /PYTHON_AMBIGUOUS/)
    await assert.rejects(preparePython(snapshot, 'double', linear, ['trial'])(), /PYTHON_HOLDOUT/)
    await assert.rejects(
      preparePython(snapshot, 'double', linear, ['variable'])(),
      /PYTHON_NO_MATCH/,
    )
  },
)
test(
  'a symmetric signature requires explicit binding and preserves the reviewed hint',
  host,
  async (t) => {
    const { snapshot } = await setup(t)
    const rows = cases.map(({ input }) => ({
      input,
      output: { sum: String(+input.total + +input.batch) },
    }))
    const learn = (bindings) => preparePython(snapshot, 'combine', rows, ['sum_pair'], bindings)()
    await assert.rejects(learn([]), /PYTHON_AMBIGUOUS/)
    const { contract: c } = await learn(['total=left'])
    assert.deepEqual(c.hints, [{ name: 'left', alias: 'total' }])
    assert.equal(c.candidates, 1)
    assert.deepEqual(
      c.parameters.map((p) => p.alias),
      ['total', 'batch'],
    )
    assert.throws(() => pythonContract.parse({ ...c, hints: [{ name: 'right', alias: 'total' }] }))
  },
)
test(
  'signature, result shape, type and both levels of policy are checked at execution',
  host,
  async (t) => {
    const { file, snapshot } = await setup(t)
    const rows = linear.map((r, i) => ({ ...r, output: { result: String(i + 2) } }))
    const spec = await preparePython(snapshot, 'add_one', rows, ['variable'])()
    const tool = learned(spec)
    const c = tool.contract
    for (const delta of [
      { reviewed: ['other'] },
      { inputs: [{ name: 'size', min: 1, max: 8 }] },
      { result: 'tuple' },
      { source: 'stdlib:math' },
    ])
      assert.throws(() => pythonContract.parse({ ...c, ...delta }))
    assert.equal(inputDomain(c)('size', '004'), false)
    assert.equal(inputDomain(c)('size', '400'), true)
    const policy = {
      allowOrigin: [],
      allowWrite: [],
      allowPython: [file],
      allowFunction: ['add_one', 'other'],
    }
    const grants = await resolveGrants(policy)
    assert.deepEqual(grants.scope(grants.authorize([tool])).allowFunction, ['add_one'])
    for (const delta of [
      { allowPython: [] },
      { allowFunction: [] },
      { allowFunction: ['variable'] },
    ])
      assert.deepEqual((await resolveGrants({ ...policy, ...delta })).authorize([tool]), [])
    for (const input of [{ size: '7.2' }, { size: '4', unit: '3' }, {}])
      await assert.rejects(runPython(c, input, grants.python), /PYTHON_INPUT/)
    assert.deepEqual(await runPython(c, { size: '88' }, grants.python), { result: '89' })
    await assert.rejects(runPython(c, { size: '101' }, grants.python), /PYTHON_RESULT/)
    await assert.rejects(
      runPython({ ...c, programDigest: hash('x') }, { size: '1' }, grants.python),
      /PYTHON_CHANGED/,
    )
    await assert.rejects(loadPythonSources([file, file]), /DUPLICATE_SOURCE/)
    await assert.rejects(reviewedSource(file, hash('wrong')), /PYTHON_CHANGED/)
  },
)
test(
  'actual stdio tool learns reordered arguments and record fields, refuses drift even after startup',
  host,
  async (t) => {
    const { snapshot, file, save, run, read } = await setup(t)
    await save('rows.json', cases)
    const args = [
      'paper.py',
      '--expect-source',
      snapshot.sourceDigest,
      '--candidate',
      'needs',
      '--candidate',
      'floor_only',
      '--examples',
      'rows.json',
      '--name',
      'pack_size',
      '--tools',
      'tools',
    ]
    await assert.rejects(run('learn-python', ...args), /confirm-python/)
    const r = await run('learn-python', ...args, '--confirm-python')
    assert.deepEqual(
      r.parameters.map((p) => p.alias),
      ['total', 'batch'],
    )
    assert.deepEqual(
      r.fields.map((f) => f.key),
      ['pieces', 'remaining'],
    )
    assert.equal(r.candidates, 4)
    const tool = await read(r.file)
    assert.equal(r.fingerprint, tool.evidence.fingerprint)
    assert.doesNotMatch(JSON.stringify(tool), /paper\.py|remaining":|def needs|\/Users|a2m-python-/)
    assert.deepEqual(catalog([tool]).tools[0].args, [
      '--allow-python',
      'REVIEWED_PYTHON_FILE',
      '--allow-function',
      'pack_size',
      '--only',
      'pack_size',
    ])
    const flags = [
      '--tools',
      'tools',
      '--allow-python',
      'paper.py',
      '--allow-function',
      'pack_size',
      '--only',
      'pack_size',
    ]
    const config = (await run('config', ...flags)).mcpServers.any2mcp
    assert.ok(config.args.includes('--pin'))
    await using(config, async ({ call, request }) => {
      for (const [batch, total, boxes, left] of [
        ['4', '21', '6', '1'],
        ['3', '72', '24', '0'],
      ])
        assert.deepEqual(await call('pack_size', { batch, total }), { boxes, left })
      const invalid = await request('pack_size', { total: '17', batch: '0' })
      assert.ok(invalid.isError)
      assert.match(invalid.content[0].text, /PYTHON_FAILED/)
      await writeFile(file, source + '# changed\n')
      assert.ok((await request('pack_size', cases[0].input)).isError)
    })
    await assert.rejects(run('config', ...flags), /all required grants/)
  },
)
test(
  'an upgraded implementation may rename and reorder internal fields only after replay of the original evidence',
  host,
  async (t) => {
    const { run, save, read, snapshot, root } = await setup(t)
    await save('rows.json', cases)
    const learn = (file, digest, method, dir, ...extra) =>
      run(
        'learn-python',
        file,
        '--expect-source',
        digest,
        '--candidate',
        method,
        '--name',
        'packing',
        '--examples',
        'rows.json',
        '--tools',
        dir,
        '--confirm-python',
        ...extra,
      )
    const a = await learn('paper.py', snapshot.sourceDigest, 'needs', 'old')
    const old = await read(a.file)
    const review = ['--previous', a.file, '--pin', a.fingerprint]
    const next = join(root, 'next.py')
    await writeFile(
      next,
      'def bins(capacity: int, pieces: int):\n    return (pieces % capacity, (pieces + capacity - 1)//capacity)\n',
    )
    const second = await inspectPython(next)
    const upgrade = (...extra) => learn('next.py', second.sourceDigest, 'bins', 'fresh', ...extra)
    await assert.rejects(upgrade('--previous', a.file, '--pin', hash('invalid')), /PYTHON_PIN/)
    const b = await upgrade(...review)
    assert.ok(b.changedSource && b.changedMethod && b.changedProjection && b.changedParameters)
    assert.deepEqual(await read(a.file), old)
    const newer = await read(b.file)
    assert.equal(old.contract.examplesDigest, newer.contract.examplesDigest)
    assert.deepEqual(newer.contract.inputs, old.contract.inputs)
    assert.deepEqual(newer.contract.outputs, old.contract.outputs)
    assert.match(JSON.stringify(await run('diff', 'fresh', '--tools', 'old')), /parametersDigest/)
    const changed = cases.slice().reverse()
    assert.throws(
      () => preparePython(second, 'packing', changed, ['bins'], [], old.contract),
      /PYTHON_BASELINE/,
    )
  },
)
test(
  'bulk plan checks every grant and approved case, keeps no partial directory on late failure',
  host,
  async (t) => {
    const { root, file, snapshot } = await setup(t)
    const first = {
      name: 'package_size',
      snapshot: snapshot.sourceDigest,
      candidates: ['needs'],
      examples: cases,
    }
    const good = {
      name: 'twice_size',
      snapshot: snapshot.sourceDigest,
      candidates: ['unique'],
      examples: linear,
    }
    const plan = (...tools) => planKit({ version: 1, tools }, [file])
    await assert.rejects(plan(first, first), /KIT_FORMAT/)
    await assert.rejects(plan({ ...first, snapshot: hash('stale') }), /KIT_SCOPE/)
    await assert.rejects(plan(first, { ...good, candidates: ['unknown'] }), /PYTHON_CANDIDATE/)
    const bad = await plan(first, { ...good, candidates: ['trial'] })
    const dest = join(root, 'final')
    await assert.rejects(bad.install(dest, bad.report.planDigest), /PYTHON_HOLDOUT/)
    assert.deepEqual(await readdir(root), ['paper.py'])
    const ok = await plan(first, good)
    await assert.rejects(ok.install(dest, bad.report.planDigest), /PYTHON_KIT_CHANGED/)
    const { tools } = await ok.install(dest, ok.report.planDigest)
    assert.equal(tools.length, 2)
    await assert.rejects(ok.install(dest, ok.report.planDigest), /PYTHON_KIT_EXISTS/)
  },
)
test(
  'inline generation previews all Python grants, refresh checks the original source and demonstrations',
  host,
  async (t) => {
    const { run, read, save, snapshot } = await setup(t)
    const project = {
      version: 1,
      name: 'new_boxes',
      sources: [
        {
          kind: 'python',
          name: 'double_size',
          snapshot: snapshot.sourceDigest,
          candidates: ['unique'],
          examples: linear,
        },
      ],
      examples: [4, 5, 6].map((x) => ({
        input: { units: String(x) },
        output: { total: String(x * 2) },
      })),
    }
    await save('inline.json', project)
    const flags = [
      '--allow-python',
      'paper.py',
      '--allow-function',
      'double_size',
      '--confirm-samples',
    ]
    const approval = ['--allow-python-candidate', 'double_size.unique']
    const make = (...grants) =>
      run('generate', 'inline.json', '--out', 'bundle', ...flags, ...grants)
    await assert.rejects(make(), /GENERATE_PYTHON_REQUIRED/)
    const result = await make(...approval)
    const config = (await read('bundle/mcp.json')).mcpServers.any2mcp
    assert.ok(!config.args.includes('--allow-python-candidate'))
    await using(config, async ({ call }) =>
      assert.deepEqual(await call('new_boxes', { units: '13' }), { total: '26' }),
    )
    const review = (file, ...grants) =>
      run('refresh', file, '--bundle', 'bundle', '--pin', result.pin, ...flags, ...grants)
    await assert.rejects(review('inline.json'), /GENERATE_PYTHON_REQUIRED/)
    assert.equal((await review('inline.json', ...approval)).status, 'healthy')
    project.sources[0].examples = linear.slice().reverse()
    await save('change.json', project)
    await assert.rejects(review('change.json', ...approval), /REFRESH_SOURCE/)
  },
)
