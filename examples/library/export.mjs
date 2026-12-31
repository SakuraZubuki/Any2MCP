import { verifyProfiles } from './validate.mjs'
import { records as packages, zones } from '../walkthrough/support.mjs'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
export async function exportProfiles({ root, run, flags, read, decision, results, measures }) {
  const status = await run('export-profiles', '--tools', 'tools', '--out', 'profiles', ...flags)
  const { total, records, providers, pin } = await read('profiles/index.json')
  assert.equal(total, status.total)
  assert.equal(pin, (await read('catalog.json')).pin)
  const trials = await verifyProfiles(records, read, root)
  await writeFile(join(root, 'trials.json'), JSON.stringify(trials, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  })
  const html = await renderLibrary({
    records,
    providers,
    decision,
    results,
    trials,
    read,
    measures,
  })
  await writeFile(join(root, 'index.html'), html, { flag: 'wx', mode: 0o600 })
  return total
}

export async function renderLibrary({
  records,
  providers,
  decision,
  results,
  trials,
  read,
  measures,
}) {
  assert.equal(trials.length, records.length)
  const labels = JSON.parse(
    await readFile(new URL('../profiles/labels.json', import.meta.url), 'utf8'),
  )
  const template = await readFile(new URL('./index.html', import.meta.url), 'utf8')
  const sheets = providers.sheet ? await read('sheet-kit.json') : []
  assert.equal(sheets.length, providers.sheet ?? 0)
  for (const [i, entry] of records.entries()) {
    const cfg = await read('profiles/' + entry.file)
    const args = cfg.mcpServers['a2m_' + entry.name].args
    assert.ok(args.includes(entry.pin))
    assert.deepEqual(
      args.filter((_, i) => args[i - 1] === '--only'),
      [entry.name],
    )
    assert.equal(trials[i].name, entry.name)
    entry.label = labels[entry.name] ?? entry.label
    if (entry.provider === 'sheet') {
      const proof = sheets.find((r) => r.name === entry.name)
      assert.ok(proof)
      const names = (fields) => fields.map((f) => f.name + ' (' + f.column + ')').join('、')
      entry.sheet =
        names(proof.inputs) +
        ' → ' +
        names(proof.outputs) +
        '。训练 ' +
        proof.training +
        ' 组，独立验收 ' +
        proof.heldOut +
        ' 组。'
    }
  }
  const parcels = packages.slice(3).map(([, hall, grams]) => ({ hall, zone: zones[hall], grams }))
  const view = { records, providers, decision, results, parcels, trials, measures }
  const html = template.replace('@@DATA@@', () => JSON.stringify(view).replaceAll('<', '\\u003c'))
  return html
}
