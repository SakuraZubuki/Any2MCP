import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  appendFile,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectEditor, verifyEditor } from '../dist/lsp/bundle.js'
import { address, languages, operations } from '../dist/lsp/model.js'

const contents = 'Contents/Resources/app'
const json = 'extensions/json-language-features'
const names = (language) => operations.map((op) => address(language, op).name)
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-editor-bundle-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'Other Editor.app')
  const base = join(file, contents)
  const dist = join(base, json, 'server/dist/node')
  await mkdir(dist, { recursive: true })
  return { dir, file, base, dist }
}

// Static fixtures deliberately contain invalid server code. Never launch them.
async function fixture(t) {
  const { dir, file, base, dist } = await temp(t)
  const version = '1.2.3'
  const declaration = {
    name: 'json-language-features',
    version,
    engines: { vscode: '*' },
    activationEvents: ['onLanguage:json'],
  }
  await writeFile(join(base, 'package.json'), JSON.stringify({ name: 'other', version }))
  await writeFile(
    join(base, 'product.json'),
    JSON.stringify({ darwinBundleIdentifier: 'example.fixture', version: '4.5.6' }),
  )
  await writeFile(join(base, json, 'package.json'), JSON.stringify(declaration))
  await writeFile(
    join(base, json, 'server/package.json'),
    JSON.stringify({
      name: 'vscode-json-languageserver',
      version,
      dependencies: { 'vscode-languageserver': '*' },
    }),
  )
  await writeFile(join(dist, 'jsonServerMain.js'), 'inert fixture')
  return { dir, file, base, dist, declaration }
}

test('editor inspection uses package declarations and pins every numbered chunk', async (t) => {
  const { file, base, dist } = await fixture(t)
  const a = await inspectEditor(file)
  assert.equal(a.bundle, 'example.fixture')
  assert.deepEqual(a.candidates, names('json'))
  const chunk = join(dist, '45.jsonServerMain.js')
  await writeFile(chunk, 'A')
  const b = await inspectEditor(file)
  assert.notEqual(a.digest, b.digest)
  await writeFile(chunk, 'B')
  const c = await inspectEditor(file)
  assert.notEqual(c.digest, b.digest)
  assert.deepEqual(c, await inspectEditor(file))
  await assert.rejects(verifyEditor(file, b.digest), /LSP_CHANGED/)
  assert.deepEqual(await verifyEditor(file, c.digest, []), [])
  assert.deepEqual(await verifyEditor(file, c.digest, ['lsp_python_format']), [])
  await appendFile(join(base, 'product.json'), '\n')
  assert.notEqual((await inspectEditor(file)).digest, c.digest)
  await appendFile(join(base, 'package.json'), '{}')
  assert.equal(await inspectEditor(file), undefined)
})

test('unsafe or ambiguous editor layouts do not yield candidates', async (t) => {
  const { file, base, dist, dir, declaration } = await fixture(t)
  const linked = join(dir, 'Linked.app')
  await symlink(file, linked, 'dir')
  assert.equal(await inspectEditor(linked), undefined)
  const manifest = join(base, json, 'package.json')
  for (const patch of [
    { activationEvents: ['onLanguage:css'] },
    { name: 'other' },
    { engines: {} },
    { version: 'invalid' },
  ]) {
    await writeFile(manifest, JSON.stringify({ ...declaration, ...patch }))
    assert.equal(await inspectEditor(file), undefined)
  }
  await writeFile(manifest, JSON.stringify(declaration))
  const extra = join(dist, 'extra.js')
  await writeFile(extra, 'unknown file')
  assert.equal(await inspectEditor(file), undefined)
  await rm(extra)
  const chunk = join(dist, '321.jsonServerMain.js')
  await symlink(join(dist, 'jsonServerMain.js'), chunk)
  assert.equal(await inspectEditor(file), undefined)
  await rm(chunk)
  await writeFile(chunk, Buffer.alloc(4 * 1024 * 1024))
  assert.equal(await inspectEditor(file), undefined)
})

const live = process.platform === 'darwin' && process.env.ANY2MCP_LSP_BUNDLE_TEST === '1'
for (const editor of ['Qoder CN IDE', 'Visual Studio Code']) {
  test(
    editor + ' verifies built-in methods, independent evidence and exact replay pins',
    {
      skip: live
        ? false
        : 'Opt in after reviewing the installed editor with ANY2MCP_LSP_BUNDLE_TEST=1',
    },
    async (t) => {
      const original = join('/Applications', editor + '.app')
      const full = await inspectEditor(original)
      assert.deepEqual(full.candidates, languages.flatMap(names))
      const tools = await verifyEditor(original, full.digest)
      assert.deepEqual(
        tools.map((x) => x.name),
        full.candidates,
      )
      for (const tool of tools) {
        const { language, operation, probes, programDigest, witnessDigest } = tool.evidence
        assert.equal(probes, 2)
        for (const digest of [programDigest, witnessDigest]) assert.match(digest, /^[a-f0-9]{64}$/)
        const [text, symbol] = {
          json: ['{\n"city":"西安"\n}', 'city'],
          css: ['.studio{\ncolor:blue;\n}', '.studio'],
          html: ['<article>\n<h1>Garden</h1>\n</article>', 'article'],
        }[language]
        const answer = await tool.run(text)
        if (operation === 'format') assert.match(answer.text, /\n  \S/)
        else if (operation === 'symbols') assert.equal(JSON.parse(answer.result)[0].name, symbol)
        else assert.deepEqual(JSON.parse(answer.result), [{ startLine: 0, endLine: 1 }])
      }

      // A second installation with just the same built-in JSON server.
      const { file, base, dist } = await temp(t)
      const from = join(original, contents)
      const out = join(json, 'server/dist/node')
      const scripts = await readdir(join(from, out))
      for (const part of [
        'package.json',
        'product.json',
        join(json, 'package.json'),
        join(json, 'server/package.json'),
        ...scripts.map((x) => join(out, x)),
      ])
        await copyFile(join(from, part), join(base, part))
      const partial = await inspectEditor(file)
      assert.notEqual(partial.digest, full.digest)
      assert.deepEqual(partial.candidates, names('json'))
      const [format] = await verifyEditor(file, partial.digest, ['lsp_json_format'])
      assert.deepEqual(format.evidence, tools[0].evidence)
      await assert.rejects(format.run('{"$ref":"other"}'), /LSP_INPUT/)
      assert.equal((await format.run('{"plant":"🌿"}')).text, '{\n  "plant": "🌿"\n}')
      const target = join(dist, scripts.find((x) => /^\d/.test(x)) ?? 'jsonServerMain.js')
      const before = await readFile(target)
      await appendFile(target, '\n')
      await assert.rejects(format.run('{"plant":"🌿"}'), /LSP_CHANGED/)
      await assert.rejects(verifyEditor(file, partial.digest), /LSP_CHANGED/)
      await writeFile(target, before)
      assert.deepEqual(await inspectEditor(file), partial)
    },
  )
}
