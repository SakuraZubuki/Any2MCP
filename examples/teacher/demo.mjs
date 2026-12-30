import assert from 'node:assert/strict'
import { dirname, join, resolve } from 'node:path'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { Command } from 'commander'
import { commands, consume, quote, records, using, verifyPlugin } from '../walkthrough/support.mjs'
import { testGrants } from '../studio/permissions.mjs'

export async function prepare(folder, { installed = false, full = false } = {}) {
  const path = resolve(folder)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await mkdir(path, { mode: 0o700 })
  const root = await realpath(path)
  const { run, save, read } = commands(root, installed)
  let other = []
  let total = 3
  if (full) {
    const kit = await run(
      'learn-kit',
      '--out',
      'tools',
      '--with-calc',
      '--with-units',
      '--with-icu',
      '--with-lsp',
      '--with-office',
    )
    other = [
      ...testGrants(true),
      '--allow-calc',
      '--allow-units',
      '--allow-icu',
      ...['json', 'css', 'html'].flatMap((lang) => ['--allow-lsp', lang]),
    ]
    total += kit.total
  }
  const plugin = await verifyPlugin(root, run)
  await writeFile(
    join(root, 'packages.csv'),
    'parcel,outbound,grams,returns,backweight\n' +
      records.map((r) => r.join(',')).join('\n') +
      '\n',
    { mode: 0o600, flag: 'wx' },
  )
  await run(
    'learn-dataset',
    'packages.csv',
    '--key',
    'parcel',
    '--name',
    'parcels',
    '--tools',
    'tools',
  )
  const flags = [
    '--workspace',
    'tasks',
    '--confirm-samples',
    '--tools',
    'tools',
    ...plugin,
    '--allow-dataset',
    'packages.csv',
    ...other,
  ]
  const config = await run('teacher-config', ...flags)
  await save('teacher.json', config)
  return { read, total, teacher: config.mcpServers.any2mcp_teacher }
}

export async function teachShipping(folder, options) {
  const { read, teacher, total } = await prepare(folder, options)
  const name = 'shipping_fee'
  const task = await using(teacher, async ({ call }) => {
    assert.equal((await call('a2m_catalog', {})).approved, total)
    const step = async (tool, input) => (await call('a2m_step', { tool, input })).output
    for (const row of records.slice(0, 2)) {
      const { input } = quote(row)
      await call('a2m_begin', { input })
      const parcel = await step('parcels', { key: input.parcel })
      const region = await step('delivery_zone', { hall: parcel.value_1 })
      const amount = await step('freight_cost', { zone: region.zone, grams: parcel.value_2 })
      await call('a2m_finish', { output: { fee: amount.cents } })
    }
    const preview = await call('a2m_preview', {})
    assert.deepEqual(
      preview.workflow.steps.map((s) => s.args),
      [
        { key: 'input.parcel' },
        { hall: 'step1.value_1' },
        { zone: 'step2.zone', grams: 'step1.value_2' },
      ],
    )
    assert.deepEqual(preview.workflow.outputs, { fee: 'step3.cents' })
    const task = await call('a2m_publish', { name, holdout: quote(records[2]) })
    assert.equal(task.mode, 'team')
    assert.equal(task.verification.passed, 3)
    return task
  })
  const config = await read('tasks/' + task.config)
  const results = await consume(config)
  const report = await read('tasks/' + name + '/report.json')
  assert.equal(report.recording.recordedCalls, 6)
  assert.equal(report.recording.replayedCalls, 6)
  assert.equal(report.selected.length, 3)
  assert.doesNotMatch(JSON.stringify(report), /BOX-10|H-10|"2035"|H-20|East|West/)
  return {
    approved: total,
    recording: report.recording,
    verification: task.verification,
    newOrders: results.length,
    config: 'tasks/' + task.config,
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opts = new Command()
    .requiredOption('--out <directory>', 'fresh private directory')
    .option('--installed', 'use the trusted local installation under node_modules')
    .option('--full', 'also discover the full local kit including Units, LSP, ICU and LibreOffice')
    .parse()
    .opts()
  console.log(JSON.stringify(await teachShipping(opts.out, opts), null, 2))
}
