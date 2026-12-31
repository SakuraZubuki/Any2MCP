import assert from 'node:assert/strict'
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { Command } from 'commander'
import { liveCommands } from '../dist/live/cli.js'
import { createLive, loadLive } from '../dist/live/index.js'
import { getSource, hash, mounted, source } from '../dist/live/local.js'
import { VERSION } from '../dist/version.js'

const entry = 'home-1.html'
const detail = 'reports/v2/case_2.html'
const pages = [detail, 'summary.html']
const assets = ['ui/theme.css', 'ui/app.min.js']
const bytes = {
  [entry]: '<!doctype html><a href="summary.html">汇总</a>',
  [detail]: '<p>详情</p>\n',
  'summary.html': '<a href="reports/v2/case_2.html">View</a>',
  'ui/theme.css': 'p { color: green }',
  'ui/app.min.js': '/* static */',
  'hidden.html': 'not selected',
}
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-site-source-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const file = (name) => join(dir, name)
  for (const [name, data] of Object.entries(bytes)) {
    await mkdir(dirname(file(name)), { recursive: true })
    await writeFile(file(name), data)
  }
  return { file, inspect: () => getSource('explore', file(entry), assets, pages) }
}

test('only live-explore accepts repeated relative page approvals for a local entry', async (t) => {
  const { file } = await fixture(t)
  const program = new Command()
  liveCommands(program)
  const cmd = (family) => program.commands.find((c) => c.name() === 'live-' + family)
  const explore = cmd('explore')
  assert.deepEqual(explore.parseOptions(pages.flatMap((p) => ['--page', p])).unknown, [])
  assert.deepEqual(explore.opts().page, pages)
  for (const family of ['code', 'web', 'desktop']) {
    assert.ok(cmd(family).parseOptions(['--page', detail]).unknown.length)
    await assert.rejects(
      createLive(family, file(entry), { page: pages, confirmOpen: true, out: file('unused') }),
      /LIVE_PAGES/,
    )
  }
  for (const url of [
    'http://127.0.0.1:54321/start.html',
    'https://example.invalid/start.html',
    'file:///start.html',
  ]) {
    await assert.rejects(getSource('explore', url, [], pages), /LIVE_PAGES/)
  }
})

// Use raw request targets so URL normalization cannot mask alias handling.
function get(base, path, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = request(base, { path, method, agent: false }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('error', reject)
      res.on('end', () =>
        resolve({
          status: res.statusCode,
          body: Buffer.concat(chunks),
          type: res.headers['content-type'],
        }),
      )
    })
    req.on('error', reject)
    req.end()
  })
}

test('mount serves immutable HTML and assets at exactly the approved paths and MIME types', async (t) => {
  const { file, inspect } = await fixture(t)
  const site = await inspect()
  assert.deepEqual(site.pages, [...pages].sort())
  assert.deepEqual(
    site,
    await getSource('explore', file(entry), [...assets].reverse(), [...pages].reverse()),
  )
  await mounted(site, async (url) => {
    assert.equal(new URL(url).pathname, '/' + entry)
    assert.equal(new URL(url).hostname, '127.0.0.1')
    await writeFile(file(detail), 'changed after capture')
    for (const name of [entry, ...pages, ...assets]) {
      const reply = await get(url, '/' + name)
      assert.equal(reply.status, 200)
      assert.deepEqual(reply.body, Buffer.from(bytes[name]))
      assert.equal(
        reply.type,
        name.endsWith('.html')
          ? 'text/html; charset=utf-8'
          : name.endsWith('.css')
            ? 'text/css'
            : 'text/javascript',
      )
    }
    for (const path of [
      '/',
      '/hidden.html',
      '/summary.html?x',
      '/Summary.html',
      '/%73ummary.html',
      '/reports/../summary.html',
      '//summary.html',
      '/ui/app.min.js/',
    ]) {
      assert.equal((await get(url, path)).status, 404, path)
    }
    for (const method of ['HEAD', 'POST'])
      assert.equal((await get(url, '/' + entry, method)).status, 404)
  })
  await assert.rejects(
    mounted(site, () => assert.fail()),
    /LIVE_CHANGED/,
  )
})

test('each path and file participates in the source digest and in every reopen', async (t) => {
  const { file, inspect } = await fixture(t)
  const site = await inspect()
  for (const name of [entry, ...pages, ...assets]) {
    await writeFile(file(name), bytes[name] + ' ')
    assert.notEqual((await inspect()).digest, site.digest)
    await assert.rejects(
      mounted(site, () => assert.fail()),
      /LIVE_CHANGED/,
    )
    await writeFile(file(name), bytes[name])
  }
  await writeFile(file('other.html'), bytes[detail])
  const renamed = await getSource('explore', file(entry), assets, ['summary.html', 'other.html'])
  assert.notEqual(renamed.digest, site.digest)
  await assert.rejects(
    mounted({ ...site, pages: renamed.pages }, () => assert.fail()),
    /LIVE_CHANGED/,
  )
  await writeFile(file('hidden.html'), 'unrelated')
  assert.deepEqual(await inspect(), site)
})

test('relative page declarations reject invalid names, duplicate paths, aliases and non-files', async (t) => {
  const { file, inspect } = await fixture(t)
  const site = await inspect()
  const check = (list) => getSource('explore', file(entry), [], list)
  for (const list of [
    [detail, detail],
    [entry],
    ['/summary.html'],
    [file(detail)],
    ['../summary.html'],
    ['reports/../summary.html'],
    ['./summary.html'],
    ['reports//case_2.html'],
    ['bad.name.html'],
    ['bad%20name.html'],
    ['style.css'],
    ['a.htm'],
    ['reports\\case.html'],
    ['x'.repeat(65) + '/case.html'],
    Array.from({ length: 13 }, (_, i) => i + '.html'),
  ]) {
    await assert.rejects(check(list), /LIVE_PAGES/)
    assert.equal(source.safeParse({ ...site, pages: list }).success, false)
  }
  await assert.rejects(getSource('explore', file('old.name.html'), [], pages), /LIVE_PAGES/)
  await mkdir(file('folder.html'))
  await symlink(file(entry), file('alias.html'))
  await symlink(file('reports'), file('copy'), 'dir')
  await writeFile(file('reports/index.html'), bytes[entry])
  await assert.rejects(
    getSource('explore', file('copy/index.html'), [], ['v2/case_2.html']),
    /LIVE_PAGES/,
  )
  await link(file(detail), file('hard.html'))
  for (const list of [
    ['missing.html'],
    ['folder.html'],
    ['alias.html'],
    ['copy/v2/case_2.html'],
    [detail, 'hard.html'],
  ]) {
    await assert.rejects(check(list), /LIVE_(PAGES|FILE)/)
  }
  await assert.rejects(getSource('explore', file('alias.html'), [], pages), /LIVE_FILE/)
  await rm(file(detail))
  await symlink(file('summary.html'), file(detail))
  await assert.rejects(
    mounted(site, () => assert.fail()),
    /LIVE_PAGES/,
  )
})

test('individual HTML files and the combined additional pages have independent limits', async (t) => {
  const { file } = await fixture(t)
  const names = Array.from({ length: 12 }, (_, i) => 'p' + i + '.html')
  const max = 512 * 1024
  for (const name of names) await writeFile(file(name), 'x')
  const inspect = () => getSource('explore', file(entry), [], names)
  assert.equal((await inspect()).pages.length, 12)
  await writeFile(file(names[0]), Buffer.alloc(max + 1))
  await assert.rejects(inspect(), /LIVE_FILE/)
  for (const name of names.slice(0, 8)) await writeFile(file(name), Buffer.alloc(max))
  await assert.rejects(inspect(), /LIVE_PAGES/)
})

test('a multi-page manifest cannot be relabeled as a single-page provider even with a matching pin', async (t) => {
  const { file, inspect } = await fixture(t)
  const manifest = {
    version: 1,
    engine: VERSION,
    source: await inspect(),
    visible: false,
    explore: true,
    edit: false,
    identity: {},
    actions: [{ name: 'web_read', description: 'Read', mutates: false, inputSchema: {} }],
  }
  async function load(explore) {
    const encoded = JSON.stringify({ ...manifest, explore })
    await writeFile(file('live.json'), encoded)
    return loadLive(file('.'), hash(encoded), { confirmOpen: true })
  }
  assert.deepEqual(await load(true), manifest)
  await assert.rejects(load(false), /LIVE_PIN/)
})

test('single-page approvals retain the original root path and digest format', async (t) => {
  const { file } = await fixture(t)
  const single = await getSource('web', file(entry), assets)
  assert.deepEqual(single, await getSource('explore', file(entry), assets, []))
  assert.equal('pages' in single, false)
  const pairs = [
    ['/', hash(bytes[entry])],
    ...[...assets].sort().map((name) => ['/' + name, hash(bytes[name])]),
  ]
  assert.equal(single.digest, hash(JSON.stringify(pairs)))
  await mounted(single, async (url) => {
    assert.equal(new URL(url).pathname, '/')
    assert.deepEqual((await get(url, '/')).body, Buffer.from(bytes[entry]))
    assert.equal((await get(url, '/' + entry)).status, 404)
  })
})
