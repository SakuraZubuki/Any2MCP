import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  discoverHelp,
  parseHelp,
  runHelp,
  describeHelp,
  isHelpIdentity,
  helpContract,
} from '../dist/help/index.js'
import { locate, readUsage } from '../dist/help/recipes.js'

const example = await readFile(new URL('../examples/help/notebook.txt', import.meta.url), 'utf8')

test('unknown programs are reported as candidates with line numbers only', async () => {
  const { tools, report } = await discoverHelp('notebook', example)
  assert.deepEqual(tools, [])
  assert.equal(report.verified, 0)
  assert.deepEqual(report.command, { name: 'notebook', line: 1 })
  assert.deepEqual(report.subcommands, [
    { name: 'new', line: 4 },
    { name: 'print', line: 5 },
  ])
  assert.deepEqual(report.options[0], {
    name: '--format',
    line: 8,
    aliases: ['-f'],
    parameters: ['FORMAT'],
    choices: ['plain', 'markdown', 'html'],
  })
  assert.deepEqual(report.options[1].choices, ['a4', 'letter'])
  assert.equal(report.options[3].parameters.length, 0)
  assert.ok(
    report.unknowns.some((item) => item.reason === 'needs-reviewed-stdin-binding-and-sample'),
  )
  assert.doesNotMatch(
    JSON.stringify(report),
    /Output style|Printed heading|Create a local document/,
  )
})

test('read usage, subcommands, positionals and aliases across terminal conventions', () => {
  const help = [
    '\uFEFFUsage:',
    '  report {new,show} [--out PATH] <input file>',
    '',
    'Positional arguments:',
    '  input_file   a document',
    '\u001b[1mGlobal flags:\u001b[0m',
    '  --out=PATH   write here',
    '  -f, --format [plain|xml]  encoding',
    '  -h, --help  print usage',
    'Examples:',
    '    --not-an-option',
  ].join('\r\n')
  const report = parseHelp('report', help)
  assert.equal(report.command.line, 2)
  assert.deepEqual(report.positionals, [{ name: 'input_file', line: 5 }])
  assert.deepEqual(
    report.subcommands.map((c) => c.name),
    ['new', 'show'],
  )
  assert.deepEqual(
    report.options.map((o) => o.name),
    ['--out', '--format', '--help'],
  )
  assert.deepEqual(report.options[0].parameters, ['PATH'])
  assert.deepEqual(report.options[1].choices, ['plain', 'xml'])
  assert.equal(report.options[2].line, 9)
  const chinese = parseHelp(
    'print-doc',
    '用法：print-doc [OPTIONS]\n子命令：\n  preview  预览\n选项：\n  -w, --width <N>   宽度',
  )
  assert.equal(chinese.subcommands[0].name, 'preview')
  assert.deepEqual(chinese.options[0].parameters, ['N'])
})

test('omit unsupported declarations and reject executable paths or oversized output', () => {
  const report = parseHelp(
    'unknown',
    'Usage: unknown\nOptions:\n  --token VALUE  example-secret\n  --host URI   invalid.example\n  --mode MODE   [default: local-text]',
  )
  assert.doesNotMatch(
    JSON.stringify(report),
    /example-secret|invalid\.example|local-text|--token|--host/,
  )
  assert.deepEqual(
    report.options.map((o) => o.name),
    ['--mode'],
  )
  assert.equal(report.unknowns.length, 2)
  for (const program of ['../jq', 'python -m json.tool', './cli', 'jq\n'])
    assert.throws(() => parseHelp(program, ''))
  for (const help of ['\0', 'x'.repeat(4097), '\n'.repeat(4096), 'a\n'.repeat(150000)])
    assert.throws(() => parseHelp('paper', help))
})

test('options require an unambiguous grammar and a matching command', async () => {
  for (const help of [
    'Options:\n  --compact-output',
    'Usage: jq [--compact-output]\nExamples:\n --compact-output',
    'Usage: sed\nOptions:\n --compact-output',
    'Usage: jq\nUsage: other\nOptions:\n --compact-output',
    'Usage: jq\nOptions:\n --compact-output\n --compact-output',
    'Usage: jq\nOptions:\n --compact-output VALUE',
    'Usage: jq\nOptions:\n --indent {2,3}',
    'Usage: jq\nOptions:\n --indent FILE',
    'Usage: jq\nOptions:\n --indent N\n   [possible values: 1, 3]',
    'Usage: jq\nOptions:\n --raw-input',
    'Usage: jq\nOptions:\n --slurp',
  ]) {
    const { tools, report } = await discoverHelp('jq', help)
    assert.equal(tools.length, 0)
    assert.equal(report.verified, 0)
    assert.ok(report.unknowns.length)
    assert.ok(report.checks.every((item) => item.status === 'not-declared'))
  }
  assert.equal(
    (await discoverHelp('python_json', 'Usage: python_json\nOptions:\n --compact')).tools.length,
    0,
  )
})

const operations = new Map()
for (const program of ['jq', 'python_json']) {
  const binary = await locate(program).catch(() => undefined)
  const help = binary ? await readUsage(program, binary).catch(() => undefined) : undefined
  const live = help ? await discoverHelp(program, help) : undefined
  for (const tool of live?.tools ?? []) operations.set(tool.name, tool.contract)
  test(
    'use supplied and installed declarations and bind the exact local program: ' + program,
    { skip: !help && 'program unavailable' },
    async () => {
      assert.ok(live.report.verified > 0)
      assert.equal(live.report.verified, live.tools.length)
      for (const { name, contract } of live.tools) {
        assert.ok(isHelpIdentity(name, contract))
        assert.ok(!isHelpIdentity('other', contract))
        assert.ok(describeHelp(contract).includes(program))
        assert.equal(contract.programDigest, binary.digest)
        assert.equal(contract.evidence.sourceDigest, live.report.sourceDigest)
        for (const ref of contract.evidence.optionLines)
          assert.ok(help.split('\n')[ref.line - 1].includes(ref.flag))
        assert.doesNotMatch(JSON.stringify(contract), /\/usr\/|\/opt\/|executable|argv|example/)
        const input = { text: '{ "z": "雪", "a": false }' }
        if (contract.operation === 'indent') input.width = '4'
        if (contract.operation === 'unquote_text') input.text = '"Value\\n雪"'
        const { text } = await runHelp(contract, input)
        if (contract.operation === 'unquote_text') assert.equal(text, 'Value\n雪')
        else if (contract.operation === 'quote_text') assert.equal(JSON.parse(text), input.text)
        else assert.deepEqual(JSON.parse(text), JSON.parse(input.text))
      }
    },
  )
}

test(
  'a partial jq help document limits the learned tool set even when other flags are installed',
  { skip: !operations.has('help_jq_compact') },
  async () => {
    const result = await discoverHelp(
      'jq',
      'Usage: jq [options]\nOptions:\n -c, --compact-output   compact JSON\nExamples:\n  --sort-keys',
    )
    assert.deepEqual(
      result.tools.map((t) => t.name),
      ['help_jq_compact'],
    )
    const spec = result.tools[0].contract
    assert.deepEqual(spec.evidence.optionLines, [{ flag: '--compact-output', line: 3 }])
    assert.equal((await runHelp(spec, { text: '[1, 2, 3]' })).text, '[1,2,3]')
    for (const extra of [
      { operation: 'missing' },
      { executable: '/tmp/example' },
      { options: [] },
      { inputs: [] },
      { recipeDigest: '0'.repeat(64) },
      { evidence: { ...spec.evidence, optionLines: [{ flag: '--tab', line: 3 }] } },
    ])
      assert.throws(() => helpContract.parse({ ...spec, ...extra }))
    await assert.rejects(
      runHelp({ ...spec, programDigest: 'f'.repeat(64) }, { text: '{}' }),
      /changed/,
    )
    await assert.rejects(runHelp(spec, { text: '{}', filename: 'ignored' }))
    await assert.rejects(runHelp(spec, { text: '{} {}' }))
  },
)

test(
  'cross-CLI roundtrip and bounded parameters on both sides',
  {
    skip: ![
      'help_python_json_compact',
      'help_jq_indent',
      'help_jq_quote_text',
      'help_jq_unquote_text',
    ].every((n) => operations.has(n)),
  },
  async () => {
    const cli = (name, args) => runHelp(operations.get(name), args)
    const data = { text: '{ "城市": "苏州", "count": 2 }' }
    const compact = await cli('help_python_json_compact', data)
    assert.match(compact.text, /\\u/)
    const pretty = await cli('help_jq_indent', { ...compact, width: '2' })
    assert.equal(pretty.text, '{\n  "城市": "苏州",\n  "count": 2\n}')
    await assert.rejects(cli('help_jq_indent', { ...compact, width: '8' }))
    const original = { text: '作品\nA "quoted" input\n' }
    const quoted = await cli('help_jq_quote_text', original)
    const escaped = await cli('help_python_json_compact', quoted)
    assert.deepEqual(await cli('help_jq_unquote_text', escaped), original)
    await assert.rejects(cli('help_jq_unquote_text', { text: '[]' }))
  },
)

test('wrapped enum preserves its own line and narrows the candidate', async () => {
  const report = parseHelp(
    'chart',
    'Usage: chart\nOptions:\n --format FORMAT\n   [possible values: plain, svg]',
  )
  assert.equal(report.options[0].choicesLine, 4)
  assert.deepEqual(report.options[0].choices, ['plain', 'svg'])
})
