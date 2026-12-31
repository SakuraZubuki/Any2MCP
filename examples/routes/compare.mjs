import { Command } from 'commander'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile, mkdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import assert from 'node:assert/strict'
import { commands, using } from '../walkthrough/support.mjs'

const options = new Command()
  .option('--out <folder>', 'keep the projects and results')
  .option('--installed')
  .parse()
  .opts()
if (options.out) {
  await mkdir(dirname(resolve(options.out)), { recursive: true, mode: 0o700 })
  await mkdir(resolve(options.out), { mode: 0o700 })
}
const root = await realpath(options.out ?? (await mkdtemp(join(tmpdir(), 'any2mcp-compare-'))))
const { run, save, read } = commands(root, options.installed)
const trials = []
const methods = ['endpoints', 'handoffs', 'ordered']
const names = ['start', 'finish']
// Ten independent items per scenario. Only four are made available to
// learning. The expected values come directly from each fixture, without
// running the search engine or reading back an inferred mapping.
const nums = [8, 3, 6, 1, 7, 4, 9, 5, 2, 0]
const fixtures = [
  {
    name: 'transit',
    rows: nums.map((i) => [
      'L' + i,
      'STOP-' + (30 + i),
      ['乐山', '科苑', '红梅', '湖滨', '春申', '江南', '迎风', '澄江', '广场', '滨河'][i],
    ]),
  },
  {
    name: 'shelves',
    rows: nums.map((i) => [
      'B' + (60 + i),
      'REF-' + (20 + i),
      'S-' + (90 + i),
      String(1600 + i * 13),
    ]),
  },
  {
    name: 'parts',
    rows: nums.map((i) => [
      'KIT-' + (70 + i),
      'LOT-' + (100 + i),
      'BIN-' + (50 + i),
      'PART-' + (120 + i),
      'MODEL-' + (30 + i),
    ]),
    competing: true,
  },
  {
    name: 'rooms',
    rows: nums.map((i) => ['DAY-' + i, 'ZONE-' + (i + 1), 'RM-' + (100 + i)]),
    competing: true,
    sameHandoffs: true,
  },
]
const digest = (s) => createHash('sha256').update(s).digest('hex')
async function test(f) {
  const { name, rows } = f
  const steps = rows[0].length - 1
  const sources = [],
    files = []
  async function file(label, pairs) {
    const file = name + '-' + label + '.csv'
    const text =
      'index_code,display\n' +
      pairs
        .map((p) => p.join(','))
        .reverse()
        .join('\n') +
      '\n'
    await writeFile(join(root, file), text, { mode: 0o600, flag: 'wx' })
    files.push(file)
    return { kind: 'dataset', snapshot: digest(text) }
  }
  for (let j = 0; j < steps; j++)
    sources.push(
      await file(
        j,
        rows.map((r) => [r[j], r[j + 1]]),
      ),
    )
  if (f.competing) {
    // One alternative maps all the way to the same two answers. The
    // intermediate observations rule it out only for the parts fixture.
    if (f.sameHandoffs)
      await file(
        'other',
        rows.map((r, i) => [r.at(-2), i < 2 ? r.at(-1) : 'OLD-' + i]),
      )
    else {
      await file(
        'other-in',
        rows.map((r, i) => [r[0], 'ALT-' + i]),
      )
      await file(
        'other-out',
        rows.map((r, i) => ['ALT-' + i, i < 2 ? r[2] : 'STALE-' + i]),
      )
    }
  }
  const permissions = files.reverse().flatMap((file) => ['--allow-dataset', file])
  for (const method of methods) {
    const known = method === 'ordered'
    const prefix = name + '-' + method
    const examples = rows.slice(0, 4).map((r, i) => ({
      input: { [names[0]]: r[0] },
      output: { [names[1]]: r.at(-1) },
      ...((known && i < 3) || (method === 'handoffs' && i < 2) ? { via: r.slice(1, -1) } : {}),
    }))
    await save(prefix + '.json', {
      name,
      version: 1,
      examples,
      ...(known ? { routes: [sources] } : { sources: [{ kind: 'dataset' }] }),
    })
    const started = performance.now()
    let report
    try {
      report = await run(
        known ? 'learn' : 'discover',
        prefix + '.json',
        ...permissions,
        '--confirm-samples',
        ...(known ? [] : ['--confirm-handoffs']),
        '--out',
        prefix,
      )
    } catch (e) {
      if (e.code !== 2) throw e
      report = JSON.parse(e.stdout)
      assert.equal(report.status, 'ambiguous')
    }
    const ms = Math.round(performance.now() - started)
    const ambiguous = report.status === 'ambiguous'
    const expected =
      !!f.competing && (method === 'endpoints' || (method === 'handoffs' && !!f.sameHandoffs))
    assert.equal(ambiguous, expected, prefix)
    const trial = {
      name,
      method,
      ms,
      decision: ambiguous ? 'refused' : 'published',
      passed: 0,
      proposals: known ? null : (report.discovery ?? report.stats).proposals,
      mcpSearchCalls: report.search?.calls ?? 0,
    }
    if (!ambiguous) {
      assert.equal(report.verification.passed, 4)
      const config = (await read(prefix + '/mcp.json')).mcpServers.any2mcp
      await using(config, async ({ call }) => {
        for (const row of rows.slice(4)) {
          const result = await call(name, { start: row[0] })
          if (result.finish === row.at(-1)) trial.passed++
        }
      })
      if (trial.passed !== 6) trial.decision = 'incorrect'
    } else assert.equal(report.candidates.length, 2)
    trials.push(trial)
    console.log(JSON.stringify(trial))
  }
}
try {
  for (const fixture of fixtures) await test(fixture)
  const summary = methods.map((method) => {
    const group = trials.filter((t) => t.method === method)
    const count = (s) => group.filter((t) => t.decision === s).length
    const sum = (k) => group.reduce((x, t) => x + t[k], 0)
    return {
      method,
      correct: count('published'),
      incorrect: count('incorrect'),
      refused: count('refused'),
      newInputsPassed: sum('passed'),
      mcpSearchCalls: sum('mcpSearchCalls'),
      ms: sum('ms'),
    }
  })
  await save('benchmark.json', { trials, summary })
  console.table(summary)
  assert.equal(
    summary.reduce((v, r) => v + r.incorrect, 0),
    0,
  )
} finally {
  if (!options.out) await rm(root, { recursive: true, force: true })
}
