import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readFile, mkdtemp, rm, writeFile, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fromOpenAPI } from '../dist/openapi.js'
import { capability, saveTool, loadTools, localOrigin, pathName } from '../dist/capability.js'
import { createServer } from '../dist/server.js'
import { document } from '../examples/demo.mjs'

const origin = 'http://127.0.0.1:8431'
const [tool] = fromOpenAPI(document, origin)

test('only canonical loopback HTTP origins and literal paths', () => {
  assert.equal(localOrigin.parse(origin), origin)
  for (const s of [
    'http://localhost:8888',
    'https://example.com',
    origin + '/',
    origin + '?q=1',
    'http://127.0.0.1:80',
    'http://user@127.0.0.1:8431',
  ]) {
    assert.equal(localOrigin.safeParse(s).success, false, s)
  }
  for (const s of ['//example.com', '/../a', '/x/{id}', '/x?foo', '/%23', '/a//b', '/foo#bar'])
    assert.equal(pathName.safeParse(s).success, false, s)
  for (const s of ['/', '/title', '/v1/users/']) assert.equal(pathName.parse(s), s)
})

test('OpenAPI conversion keeps required constraints and ignores no unsupported semantics', () => {
  assert.deepEqual(tool.contract.inputs, [{ name: 'topic', min: 1, max: 64 }])
  assert.equal(tool.evidence.source, 'documented-get')
  for (const change of [
    (d, g) => (g.requestBody = {}),
    (d, g) => (g.parameters[0].schema.enum = ['a']),
    (d, g) => (g.parameters[0].name = 'constructor'),
    (d, g) => (g.parameters[0].required = false),
    (d, g) => g.parameters.push(g.parameters[0]),
    (d, g) => (g.operationId = '../bad'),
    (d, g) => (g.responses[200].content['application/json'].schema.required = ['wrong']),
    (d) => (d.paths['/new'] = d.paths['/title']),
    (d) => (d.security = []),
    (d) => (d.paths['/title'].post = {}),
    (d) => (d.servers = [{ url: origin }]),
    (d) => (d.paths = {}),
  ]) {
    const copy = structuredClone(document)
    change(copy, copy.paths['/title'].get)
    assert.throws(() => fromOpenAPI(copy, origin))
  }
})

test('manifests are exact, immutable by default, and detect accidental edits', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = await saveTool(dir, tool)
  await assert.rejects(saveTool(dir, tool), { code: 'EEXIST' })
  assert.deepEqual(await loadTools(dir), [tool])
  assert.throws(() => capability.parse({ ...tool, script: 'ignored' }))
  const updated = JSON.parse(await readFile(file, 'utf8'))
  updated.origin = 'http://127.0.0.1:12345'
  await writeFile(file, JSON.stringify(updated))
  await assert.rejects(loadTools(dir), /Relearn/)
  await symlink(file, join(dir, 'a.json'))
  await assert.rejects(loadTools(dir), /regular/)
})

test('runtime accepts only tools on explicitly granted origins and rejects invalid grants', () => {
  assert.throws(
    () => createServer([tool], { allowOrigin: [], allowWrite: [] }),
    /No tools authorized/,
  )
  assert.throws(
    () => createServer([tool], { allowOrigin: [origin], allowWrite: ['make_title'] }),
    /permission/,
  )
})

test('CLI starts with three entry points and still resolves extended commands directly', () => {
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url))
  const help = (...args) => execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8' })
  const intro = help('--help')
  assert.match(intro, /--help-all/)
  assert.deepEqual([...intro.matchAll(/^  ([a-z][a-z-]*)\s/gm)].map((m) => m[1]).sort(), [
    'analyze',
    'app-kit',
    'connect',
    'help',
  ])
  const all = help('--help-all')
  for (const command of [
    'analyze',
    'app-kit',
    'connect',
    'live-desktop',
    'generate',
    'serve',
    'teach-flow',
  ])
    assert.match(all, new RegExp('^  ' + command + '\\s', 'm'))
  assert.match(help('help', 'generate'), /Usage: any2mcp generate/)
  assert.match(help('live-desktop', '--help'), /--linux-image/)
  assert.match(help('app-kit', 'record', '--help'), /--pin-file/)
})
