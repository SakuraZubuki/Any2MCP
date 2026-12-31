import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { call, withClient } from '../../dist/client.js'
import { commands } from '../walkthrough/support.mjs'
import { writeWorkbook } from './workbook.mjs'

const root = await mkdtemp(join(tmpdir(), 'any2mcp-ods-'))
try {
  const file = join(root, 'parts.ods')
  await writeWorkbook(file, [
    ['id', 'item', 'width', 'stock'],
    ['001', '纸箱', 12.5, 3],
    ['002', '蓝色面板', 9.125, 21],
    ['003', '货架', 42, 9],
  ])
  const { run } = commands(root)
  const name = 'part_lookup'
  const report = await run(
    'learn-dataset',
    'parts.ods',
    '--name',
    name,
    '--column',
    'item',
    '--column',
    'width',
    '--tools',
    'tools',
  )
  assert.equal(report.authorization, 'none')
  const grant = { allowOrigin: [], allowWrite: [], only: [name], allowDataset: [file] }
  const result = await withClient(join(root, 'tools'), grant, (client) =>
    call(client, name, { key: '002' }),
  )
  assert.deepEqual(result, { value_1: '蓝色面板', value_2: '9.125' })
  console.log(
    JSON.stringify(
      { format: report.format, rows: report.rows, selected: report.selected, result },
      null,
      2,
    ),
  )
} finally {
  await rm(root, { recursive: true, force: true })
}
