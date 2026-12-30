import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { statSync } from 'node:fs'
import {
  compileDesktop,
  discoverDesktop,
  runDesktop,
  desktopContract,
  demoApp,
  isDesktopIdentity,
} from '../dist/desktop/index.js'

const reference = {
  app: 'org.example.Painter',
  version: '2.4',
  controls: [],
  types: [
    { type: 'public.png', role: 'Viewer' },
    { type: 'public.png', role: 'Editor' },
  ],
  commands: [
    { name: 'resolve', parameters: 'direct', returns: 'integer' },
    { name: 'resolve', parameters: 'each', returns: 'boolean' },
    { name: 'locate', parameters: 'direct', returns: 'integer' },
  ],
}
test('desktop declarations are compiled without a GUI and ambiguous terms are excluded', () => {
  const { tools, report } = compileDesktop(reference)
  assert.equal(report.ambiguousCommands, 2)
  assert.equal(tools.length, 2)
  const [document, help] = tools
  assert.deepEqual(document.contract.inputs[0].choices, ['public.png'])
  assert.deepEqual(help.contract.inputs[0].choices, ['locate'])
  assert.equal(isDesktopIdentity(document.name, document.contract), true)
  assert.equal(isDesktopIdentity(help.name, document.contract), false)
  assert.equal(
    isDesktopIdentity(document.name, { ...document.contract, app: 'org.example.Other' }),
    false,
  )
  assert.notEqual(
    compileDesktop({ ...reference, version: '2.5' }).tools[0].contract.signature,
    document.contract.signature,
  )
})

test('desktop contracts reject undeclared commands, scripts, paths and spoofed live controls', async () => {
  const { contract } = compileDesktop(reference).tools[0]
  assert.throws(() => desktopContract.parse({ ...contract, script: 'not a field' }))
  assert.throws(() => desktopContract.parse({ ...contract, operation: 'run' }))
  assert.throws(() => compileDesktop({ ...reference, controls: [{ id: 'words', title: 'Words' }] }))
  assert.throws(() => compileDesktop({ ...reference, app: demoApp }))
  await assert.rejects(discoverDesktop('/Applications/Any.app'))
  await assert.rejects(runDesktop(contract, { uti: 'public.jpeg' }), /Unrecognized/)
  await assert.rejects(runDesktop(contract, { uti: 'public.png', extra: 'name' }))
})
test('a missing bundle returns an explicit unavailable report and no tools', async () => {
  const { tools, report } = await discoverDesktop('org.any2mcp.no-such-bundle')
  assert.deepEqual(tools, [])
  assert.equal(report.available, false)
  assert.ok(report.reason)
})

const mac = {
  skip:
    (process.platform !== 'darwin' || spawnSync('/usr/bin/xcode-select', ['-p']).status !== 0) &&
    'requires macOS and Swift',
  timeout: 100000,
}
test(
  'native MeasureDesk controls are discovered and invoked, including non-ASCII and line endings',
  mac,
  async (t) => {
    if (statSync('/dev/console').uid === 0) return t.skip('AppKit requires a graphical session')
    const { tools, report } = await discoverDesktop(demoApp)
    assert.equal(report.available, true, report.reason)
    assert.equal(report.verifiedControls, 4)
    const cases = {
      characters: ['Hello! 🔬', '8'],
      words: ['一二\t three\n four', '3'],
      lines: ['first\r\nsecond\nthird', '3'],
      bytes: ['🔬', '4'],
    }
    assert.deepEqual(
      tools.map((t) => t.contract.operation),
      Object.keys(cases),
    )
    for (const { name, contract } of tools) {
      const [text, result] = cases[contract.operation]
      assert.equal(name, 'desktop_measuredesk_' + contract.operation)
      assert.deepEqual(await runDesktop(contract, { text }), { result })
    }
    await assert.rejects(
      runDesktop({ ...tools[0].contract, version: '0' }, { text: 'demo' }),
      /changed/,
    )
  },
)
test(
  'TextEdit exposes its declared RTF role and Finder exposes a signature, not execution',
  mac,
  async (t) => {
    const textEdit = await discoverDesktop('com.apple.TextEdit')
    assert.equal(textEdit.report.available, true, textEdit.report.reason)
    const role = textEdit.tools.find((tool) => tool.name === 'desktop_textedit_document_role')
    assert.ok(role)
    assert.deepEqual(await runDesktop(role.contract, { uti: 'public.rtf' }), { result: 'Editor' })
    const finder = await discoverDesktop('com.apple.finder')
    assert.equal(finder.report.available, true, finder.report.reason)
    const command = finder.tools.find((tool) => tool.name === 'desktop_finder_command_help')
    assert.ok(command)
    assert.match(
      (await runDesktop(command.contract, { command: 'count' })).result,
      /^count\(.*\) → integer$/,
    )
  },
)
