import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { learnedLab, demonstration } from './demo.mjs'
import { loadTools, saveTool } from '../dist/capability.js'
import { call, withClient } from '../dist/client.js'

const cli = async (...args) =>
  (await promisify(execFile)(process.execPath, ['dist/cli.js', ...args])).stdout
const json = async (...args) => JSON.parse(await cli(...args))
const evidence = process.argv[2] ?? 'test/fixtures/rea-declaration.projected.json'
const { apps, dir, cleanup, policy } = await learnedLab()
try {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-release-'))
  try {
    // Only the disposable lab is allowed to auto-approve this exact, expected change.
    const candidate = join(root, 'staged')
    const release = join(root, 'reviewed')
    const workflow = join(root, 'reading-note.json')
    const current = await loadTools(dir)
    await saveTool(
      candidate,
      current.find((t) => t.name === 'save_note'),
    )
    await cli(
      'import',
      'examples/titles.openapi.json',
      '--origin',
      apps.titles,
      '--rea',
      evidence,
      '--tools',
      candidate,
    )
    const inventory = await json('catalog', 'read topic', '--tools', candidate)
    assert.equal(inventory.matched, 1)
    assert.equal(inventory.tools[0].rea.pointer, '/paths/~1title/get')
    console.log(
      '1. Cross-checked REA inventory and OpenAPI:',
      inventory.tools[0].rea.documentDigest,
    )
    const diff = await json('diff', candidate, '--tools', dir)
    assert.deepEqual(diff.summary, { changed: 1, unchanged: 1, added: 0, removed: 0 })
    const receipt = await json(
      'promote',
      candidate,
      '--tools',
      dir,
      '--out',
      release,
      '--review',
      diff.review,
    )
    assert.equal(receipt.authorization, 'none')
    assert.equal(
      (await json('diff', join(release, receipt.rollbackDirectory), '--tools', dir)).summary
        .unchanged,
      2,
    )
    console.log('2. Review matched. New catalog and independent rollback copy verified.')
    const flags = [
      '--tools',
      release,
      '--allow-origin',
      apps.titles,
      '--allow-origin',
      apps.notebook,
      '--allow-write',
      'save_note',
    ]
    await cli('suggest', 'examples/suggestions/note.json', '--out', workflow, ...flags)
    const graph = JSON.parse(await readFile(workflow, 'utf8'))
    assert.deepEqual(
      graph.steps.map((s) => s.tool),
      ['make_title', 'save_note'],
    )
    assert.equal(apps.state.reads, 0)
    assert.equal((await apps.read()).length, 1)
    console.log('3. Proposed make_title → save_note without calling either tool.')
    const topics = ['工作流演示', 'User research', 'Vérification']
    await withClient(release, { ...policy, workflow: [workflow] }, async (client) => {
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        ['reading_note'],
      )
      for (const topic of topics) {
        const result = await call(client, 'reading_note', { topic })
        assert.equal(result.confirmed, 'Reading · ' + topic)
      }
    })
    assert.deepEqual(
      (await apps.read()).map((n) => n.title),
      [demonstration, ...topics.map((t) => 'Reading · ' + t)],
    )
    assert.equal(apps.state.reads, topics.length)
    console.log(
      '4. Only reading_note exposed. Three new inputs, three independently verified notes. PASS',
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
} finally {
  await cleanup()
}
