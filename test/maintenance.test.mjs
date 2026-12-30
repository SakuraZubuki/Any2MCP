import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fromLocalTool, learned, loadTools, saveTool } from '../dist/capability.js'
import { compileDesktop } from '../dist/desktop/index.js'
import { catalog } from '../dist/toolpacks/catalog.js'
import { actions } from '../dist/help/recipes.js'
import { fromRea } from '../dist/rea/index.js'
import { digest } from '../dist/toolpacks/engine.js'
import { compareTools, promoteTools } from '../dist/maintenance/index.js'

const origin = 'http://127.0.0.1:8011'
const field = (name, max = 64) => ({ name, min: 1, max })
const read = (name = 'lookup', max = 64, limit = 80) =>
  learned({
    name,
    path: '/titles',
    origin,
    contract: {
      provider: 'openapi',
      inputs: [field('topic', max)],
      outputs: [field('title', limit)],
    },
  })
const web = (name, options = {}) =>
  learned({
    name,
    origin,
    path: '/secret_route',
    contract: {
      provider: 'flow',
      inputs: [
        {
          ...field('priority'),
          locator: 'name',
          kind: 'select',
          caption: 'secret_caption',
          choices: ['secret_first', 'secret_second'],
          options: ['Low', 'High'],
        },
        { ...field('title'), locator: 'name', kind: 'input', caption: 'Title' },
      ],
      steps: [
        { action: 'set', name: 'priority' },
        { action: 'set', name: 'title' },
        { action: 'click', kind: 'submit', button: 'secret_button', form: null },
      ],
      post: '/tasks',
      result: { match: 'title', tag: 'output', reload: true },
      demonstrations: 3,
      ...options,
    },
  })
function localCli(programDigest) {
  const recipe = catalog.find((p) => p.pack === 'wc').recipes.find((r) => r.operation === 'lines')
  return fromLocalTool({
    name: 'wc_lines',
    contract: {
      provider: 'pack',
      pack: 'wc',
      operation: 'lines',
      programDigest,
      recipeDigest: digest(JSON.stringify(recipe)),
      inputs: [field('text', 4096)],
      outputs: [{ name: 'text', min: 0, max: 4096 }],
    },
  })
}
function desktop(version) {
  const data = {
    app: 'org.example.Editor',
    version,
    types: [{ type: 'public.rtf', role: 'Editor' }],
    commands: [],
    controls: [],
  }
  return fromLocalTool(compileDesktop(data).tools[0])
}
async function dirs(t, left = [read()], right = [read('lookup', 32)]) {
  const base = await mkdtemp(join(tmpdir(), 'any2mcp-maintenance-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const old = join(base, 'old'),
    fresh = join(base, 'candidate'),
    out = join(base, 'release')
  for (const item of left) await saveTool(old, item)
  for (const item of right) await saveTool(fresh, item)
  return { base, old, fresh, out }
}

test('review is stable across dates, file formatting and order, including changes to limitations', async (t) => {
  const same = read()
  const { old, fresh } = await dirs(t, [read('alpha'), same], [read(), read('alpha')])
  const first = await compareTools(old, fresh)
  assert.equal(first.summary.unchanged, 2)
  assert.equal(first.current.digest, first.candidate.digest)
  const file = join(fresh, 'lookup.json')
  same.evidence.recordedAt = '2024-01-02T03:04:05.000Z'
  await writeFile(file, JSON.stringify(same))
  assert.deepEqual(await compareTools(old, fresh), first)
  same.evidence.limitations = ['secret_credential']
  await writeFile(file, JSON.stringify(same))
  const reread = await compareTools(old, fresh)
  assert.notEqual(first.review, reread.review)
  assert.deepEqual(reread.tools.find((x) => x.name === 'lookup').risks, ['LIMITATIONS_CHANGED'])
  assert.doesNotMatch(JSON.stringify(reread), /secret_|2024-01/)
})

test('review flags schema variance, changes to effect, UI, software and evidence without disclosing values', async (t) => {
  const newer = web('write', {
    demonstrations: 1,
    result: { match: 'title', tag: 'p', reload: false },
  })
  const flow = web('write', {
    steps: [
      { action: 'set', name: 'priority' },
      { action: 'set', name: 'title' },
      { action: 'click', kind: 'submit', button: 'secret_original', form: null },
    ],
  })
  const { old, fresh } = await dirs(
    t,
    [
      read('unused'),
      read('compatible'),
      read('narrow'),
      read('wide'),
      read('convert'),
      flow,
      localCli('a'.repeat(64)),
      desktop('1.0'),
    ],
    [
      read('new'),
      read('compatible', 128, 40),
      read('narrow', 32),
      read('wide', 64, 120),
      web('convert'),
      newer,
      localCli('b'.repeat(64)),
      desktop('1.1'),
    ],
  )
  const report = await compareTools(old, fresh)
  assert.deepEqual(report.summary, { added: 1, removed: 1, changed: 7, unchanged: 0 })
  const byName = Object.fromEntries(report.tools.map((tool) => [tool.name, tool]))
  assert.equal(byName.unused.compatibility, 'breaking')
  assert.equal(byName.compatible.compatibility, 'schema-compatible')
  assert.ok(byName.narrow.risks.includes('INPUT_NOT_BACKWARD_COMPATIBLE'))
  assert.ok(byName.wide.risks.includes('OUTPUT_NOT_BACKWARD_COMPATIBLE'))
  assert.deepEqual(
    byName.narrow.changes.find((i) => i.field === 'inputs.topic.max'),
    { field: 'inputs.topic.max', before: 64, after: 32 },
  )
  assert.ok(byName.convert.risks.includes('EFFECT_CHANGED'))
  assert.ok(byName.convert.risks.includes('WRITE_REVIEW_REQUIRED'))
  for (const key of [
    'UI_CHANGED',
    'RESULT_CHECK_CHANGED',
    'FEWER_DEMONSTRATIONS',
    'RELOAD_CHECK_REMOVED',
  ])
    assert.ok(byName.write.risks.includes(key))
  assert.ok(byName.wc_lines.risks.includes('BINARY_OR_RECIPE_CHANGED'))
  assert.ok(byName[desktop('1.1').name].risks.includes('DESKTOP_INTERFACE_CHANGED'))
  assert.doesNotMatch(JSON.stringify(report), /secret_|Low|High/)
})

test('promote publishes exact validated snapshot with a separate rollback and no config or authority', async (t) => {
  const { old, fresh, out, base } = await dirs(t, [read(), read('removed')], [web('save')])
  await writeFile(join(fresh, 'private.env'), 'secret_credential')
  await mkdir(join(fresh, 'nested'))
  await writeFile(join(fresh, 'nested', 'settings.json'), 'secret_credential')
  const oldBefore = await loadTools(old),
    freshBefore = await loadTools(fresh)
  const report = await compareTools(old, fresh)
  const result = await promoteTools(old, fresh, report.review, out)
  assert.equal(result.authorization, 'none')
  assert.deepEqual((await readdir(out)).sort(), ['.any2mcp-release', 'save.json'])
  assert.deepEqual(await loadTools(out), freshBefore)
  assert.deepEqual(await loadTools(old), oldBefore)
  assert.deepEqual(await loadTools(fresh), freshBefore)
  const receipt = await readFile(join(out, result.receipt), 'utf8')
  assert.doesNotMatch(receipt, /secret_|allow-write|allow-origin/)
  assert.equal(JSON.parse(receipt).review, report.review)
  const saved = join(out, result.rollbackDirectory)
  assert.deepEqual(await loadTools(saved), oldBefore)
  await rm(old, { recursive: true })
  const reverse = await compareTools(out, saved)
  const restored = join(base, 'restored')
  await promoteTools(out, saved, reverse.review, restored)
  assert.deepEqual(await loadTools(restored), oldBefore)
})

test('promotion rejects an altered current or candidate and a stale or malformed review', async (t) => {
  const { old, fresh, out } = await dirs(t)
  const { review } = await compareTools(old, fresh)
  await assert.rejects(promoteTools(old, fresh, 'invalid', out), /INVALID_REVIEW/)
  await assert.rejects(promoteTools(fresh, old, review, out), /STALE_REVIEW/)
  await saveTool(old, read('extra'))
  await assert.rejects(promoteTools(old, fresh, review, out), /STALE_REVIEW/)
  const second = await compareTools(old, fresh)
  await saveTool(fresh, read('other'))
  await assert.rejects(promoteTools(old, fresh, second.review, out), /STALE_REVIEW/)
  await assert.rejects(readdir(out), { code: 'ENOENT' })
})

test('publication reserves a unique destination and leaves no partial releases', async (t) => {
  const { old, fresh, out, base } = await dirs(t)
  const { review } = await compareTools(old, fresh)
  await assert.rejects(promoteTools(old, fresh, review, join(old, 'new')), /OUTPUT_OVERLAPS_SOURCE/)
  await assert.rejects(
    promoteTools(old, fresh, review, join(fresh, 'new')),
    /OUTPUT_OVERLAPS_SOURCE/,
  )
  const empty = join(base, 'empty')
  await mkdir(empty)
  await assert.rejects(promoteTools(old, fresh, review, empty), /OUTPUT_EXISTS/)
  const results = await Promise.allSettled([
    promoteTools(old, fresh, review, out),
    promoteTools(old, fresh, review, out),
  ])
  assert.equal(results.filter((x) => x.status === 'fulfilled').length, 1)
  assert.deepEqual(await loadTools(out), await loadTools(fresh))
  assert.ok(!(await readdir(base)).some((name) => name.startsWith('.any2mcp-stage-')))
  await assert.rejects(promoteTools(old, fresh, review, out), /OUTPUT_EXISTS/)
})

test('invalid manifests and directory links fail without reflecting source data', async (t) => {
  const { old, fresh, base } = await dirs(t)
  const linked = join(base, 'linked')
  await symlink(fresh, linked, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(compareTools(old, linked), /INVALID_CANDIDATE_SNAPSHOT/)
  await writeFile(join(fresh, 'lookup.json'), 'secret_malformed_json')
  await assert.rejects(
    compareTools(old, fresh),
    (e) => /INVALID_CANDIDATE_SNAPSHOT/.test(e.message) && !e.message.includes('secret_'),
  )
})

test('recheck both snapshots if the source changes during staging', async (t) => {
  const { old, fresh, out, base } = await dirs(t)
  const { review } = await compareTools(old, fresh)
  const write = fs.writeFile
  let changed = false
  const stub = t.mock.method(fs, 'writeFile', async (file, ...args) => {
    if (typeof file === 'string' && file.endsWith('receipt.json')) {
      await write(join(fresh, 'lookup.json'), JSON.stringify(read('lookup', 17)))
      changed = true
    }
    return write(file, ...args)
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(promoteTools(old, fresh, review, out), /STALE_REVIEW/)
    assert.ok(changed)
    assert.deepEqual((await readdir(base)).sort(), ['candidate', 'old'])
  } finally {
    stub.mock.restore()
    syncBuiltinESMExports()
  }
})

test('review identifies REA evidence changes independently from help and binary changes', async (t) => {
  const help = (sourceDigest) => {
    const action = actions.find((a) => a.program === 'jq' && a.recipe.operation === 'compact')
    return fromLocalTool({
      name: 'help_jq_compact',
      contract: {
        provider: 'help',
        program: 'jq',
        operation: 'compact',
        inputs: [field('text', 4096)],
        outputs: [{ name: 'text', min: 0, max: 4096 }],
        evidence: { sourceDigest, usageLine: 1, optionLines: [{ flag: action.flags[0], line: 2 }] },
        programDigest: 'd'.repeat(64),
        recipeDigest: digest(JSON.stringify(action)),
      },
    })
  }
  const spec = await readFile(new URL('../examples/titles.openapi.json', import.meta.url))
  const evidence = JSON.parse(
    await readFile(new URL('./fixtures/rea-declaration.projected.json', import.meta.url), 'utf8'),
  )
  const [query] = fromRea(evidence, spec, origin)
  const noEvidence = structuredClone(query.contract)
  delete noEvidence.rea
  const plain = learned({ name: query.name, path: query.path, origin, contract: noEvidence })
  const { old, fresh } = await dirs(t, [plain, help('5'.repeat(64))], [query, help('6'.repeat(64))])
  const report = await compareTools(old, fresh)
  const byName = Object.fromEntries(report.tools.map((t) => [t.name, t.risks]))
  assert.deepEqual(byName[query.name], ['REA_REFERENCE_CHANGED'])
  assert.deepEqual(byName.help_jq_compact, ['HELP_SOURCE_CHANGED'])
  assert.ok(!JSON.stringify(report).includes(evidence.evidence_id))
})

test('CLI diff and promote work offline and an existing server config stays on the original directory', async (t) => {
  const { old, fresh, out } = await dirs(t, [read()], [read(), read('new_tool')])
  const cli = async (...args) =>
    JSON.parse((await promisify(execFile)(process.execPath, ['dist/cli.js', ...args])).stdout)
  const config = await cli('config', '--tools', old, '--allow-origin', origin)
  const before = await cli('diff', fresh, '--tools', old)
  assert.equal(before.summary.added, 1)
  const promotion = await cli(
    'promote',
    fresh,
    '--tools',
    old,
    '--review',
    before.review,
    '--out',
    out,
  )
  assert.equal(promotion.review, before.review)
  assert.deepEqual(await cli('config', '--tools', old, '--allow-origin', origin), config)
  const previous = await cli('list', '--tools', old, '--allow-origin', origin)
  const restricted = await cli('list', '--tools', out, '--allow-origin', origin, '--only', 'lookup')
  assert.deepEqual(
    previous.tools.map((tool) => tool.name),
    ['lookup'],
  )
  assert.deepEqual(restricted.tools, previous.tools)
})
