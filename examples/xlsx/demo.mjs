import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { commands } from '../walkthrough/support.mjs'
import { writeWorkbook } from './workbook.mjs'

const root = await mkdtemp(join(tmpdir(), 'any2mcp-xlsx-'))
try {
  const { run } = commands(root)
  await writeWorkbook(join(root, 'catalog.xlsx'), [
    ['编号', '展品', '重量克', '可借'],
    ['001', '亭与桥', 1220, true],
    ['002', '月光与海岸', 450.5, false],
    ['003', '秋日', 1050, true],
  ])
  const report = await run(
    'learn-dataset',
    'catalog.xlsx',
    '--name',
    'item_details',
    '--column',
    '展品',
    '--column',
    '重量克',
    '--column',
    '可借',
    '--tools',
    'tools',
  )
  assert.equal(report.authorization, 'none')
  const result = await run(
    'call',
    'item_details',
    JSON.stringify({ key: '002' }),
    '--tools',
    'tools',
    '--allow-dataset',
    'catalog.xlsx',
    '--only',
    'item_details',
  )
  assert.deepEqual(result, { value_1: '月光与海岸', value_2: '450.5', value_3: 'false' })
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
