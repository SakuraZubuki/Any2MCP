import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { editorDemo } from '../examples/editor/demo.mjs'
import { learned } from '../dist/capability.js'
import { authorizedTools } from '../dist/catalog.js'
import { commands } from '../dist/editor/bridge.js'
import {
  checkedSelection,
  editorContract,
  isEditorIdentity,
  learnEditor,
  runEditor,
} from '../dist/editor/index.js'

const available = commands.map(() => true)
const selected = commands.indexOf('editor.action.removeDuplicateLines')
const declaration = {
  version: '1.0.0',
  programDigest: '0'.repeat(64),
  bridgeDigest: '0'.repeat(64),
  provider: 'editor',
  operation: 'deduplicate',
  command: commands[selected],
  available,
  candidates: commands.length,
  training: 2,
  heldOut: 1,
  inputs: [{ name: 'text', min: 1, max: 4096 }],
  outputs: [{ name: 'text', min: 0, max: 4096 }],
}

test('only reviewed editor actions and matching field definitions can be registered', async () => {
  const contract = editorContract.parse(declaration)
  assert.ok(isEditorIdentity('deduplicate', contract))
  assert.ok(!isEditorIdentity('elsewhere', contract))
  for (const patch of [
    { command: 'other.action' },
    { path: 'workspace' },
    { inputs: [] },
    { heldOut: 0 },
    { training: 1 },
    { available: available.map(() => false) },
    { candidates: 1 },
    { outputs: [{ name: 'text', min: 1, max: 4096 }] },
  ])
    assert.throws(() => editorContract.parse({ ...contract, ...patch }))
  const tool = learned({
    name: 'deduplicate',
    contract,
    origin: 'editor:vscode',
    path: '/deduplicate',
  })
  const policy = { allowOrigin: [], allowWrite: [] }
  assert.deepEqual(authorizedTools([tool], policy), [])
  assert.equal(authorizedTools([tool], { ...policy, allowEditor: true }).length, 1)
  await assert.rejects(
    runEditor({ ...contract, command: 'unapproved' }, { text: 'sample' }),
    /EDITOR_CONTRACT/,
  )
  await assert.rejects(runEditor(contract, { text: 'new' }), /EDITOR_CHANGED/)
  for (const args of [
    {},
    { text: 'x', arg: true },
    { text: 'a\rb' },
    { text: 'NUL\0' },
    { text: 'x'.repeat(4097) },
  ])
    await assert.rejects(runEditor(contract, args), /EDITOR_INPUT/)
})

test('the surviving action must be unique before the independent final comparison', () => {
  const evidence = {
    available,
    index: selected,
    result: 'new',
    rounds: [[0, selected], [selected]],
  }
  assert.deepEqual(checkedSelection(evidence, 2, 'new'), {
    command: commands[selected],
    available,
    candidates: commands.length,
  })
  assert.throws(() => checkedSelection(evidence, 2, 'incorrect'), /EDITOR_HOLDOUT_FAILED/)
  assert.throws(
    () =>
      checkedSelection(
        {
          ...evidence,
          rounds: [
            [0, selected],
            [0, selected],
          ],
        },
        2,
        'new',
      ),
    /EDITOR_AMBIGUOUS/,
  )
  assert.throws(
    () => checkedSelection({ ...evidence, rounds: [[0], [selected]] }, 2, 'new'),
    /EDITOR_RESPONSE/,
  )
  assert.throws(
    () => checkedSelection({ ...evidence, available: available.map(() => false) }, 2, 'new'),
    /EDITOR_RESPONSE/,
  )
  for (const error of ['EDITOR_CHANGED', 'EDITOR_AMBIGUOUS', 'EDITOR_NO_MATCH', 'EDITOR_DOCUMENT'])
    assert.throws(() => checkedSelection({ error }, 2, 'new'), new RegExp(error))
})

test('learning requires an explicit confirmation and different independent demonstrations', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-editor-permission-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await assert.rejects(
    promisify(execFile)(process.execPath, [
      'dist/cli.js',
      'learn-editor',
      '--name',
      'deduplicate',
      '--tools',
      dir,
      '--examples',
      'examples/editor/lines.json',
    ]),
    /--confirm-editor/,
  )
  assert.deepEqual(await readdir(dir), [])
  const a = { input: 'a', output: 'A' },
    b = { input: 'b', output: 'B' },
    c = { input: 'c', output: 'C' }
  for (const examples of [
    [a, b],
    [a, b, a],
    [a, { ...b, output: 'A' }, c],
    [{ ...a, flag: 'x' }, b, c],
    [a, b, { ...c, input: 'bad\r\n' }],
  ])
    await assert.rejects(learnEditor('upper', examples), /EDITOR_EXAMPLES/)
})

test(
  'isolated stable VS Code learns a text transformation and MCP applies it to unseen lines',
  {
    skip:
      process.env.ANY2MCP_EDITOR_TEST !== '1'
        ? 'Set ANY2MCP_EDITOR_TEST=1 to explicitly start temporary VS Code test windows'
        : false,
  },
  async (t) => {
    const report = await editorDemo()
    t.diagnostic(JSON.stringify(report))
    assert.equal(report.command, 'editor.action.removeDuplicateLines')
    assert.equal(report.training, 2)
    assert.equal(report.heldOut, 1)
    assert.equal(report.result.text, 'Lake\nForest\nCloud')
  },
)
