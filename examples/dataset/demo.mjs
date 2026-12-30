import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const dir = await mkdtemp(join(tmpdir(), 'any2mcp-datasets-'))
const cli = async (...args) =>
  JSON.parse(
    (await promisify(execFile)(process.execPath, ['dist/cli.js', ...args, '--tools', dir])).stdout,
  )
const works = 'examples/dataset/works.csv',
  halls = 'examples/dataset/halls.tsv',
  visits = 'examples/dataset/visits.json'
try {
  await cli('learn-dataset', works, '--name', 'hall_code', '--column', '展厅代码')
  await cli(
    'learn-dataset',
    works,
    '--name',
    'work_notes',
    '--column',
    '展品',
    '--column',
    '导览备注',
  )
  await cli('learn-dataset', halls, '--name', 'hall_name', '--column', '馆名')
  await cli(
    'learn-dataset',
    visits,
    '--name',
    'visit_info',
    '--key',
    '馆名',
    '--column',
    '开放',
    '--column',
    '票价',
  )
  const notes = await cli(
    'call',
    'work_notes',
    '{"key":"001"}',
    '--allow-dataset',
    works,
    '--only',
    'work_notes',
  )
  assert.equal(notes.value_2, '入口, 第一展柜\n标签为"海岸"')
  const args = [
    ...[works, halls, visits].flatMap((file) => ['--allow-dataset', file]),
    ...['hall_code', 'hall_name', 'visit_info'].flatMap((name) => ['--only', name]),
  ]
  const visit = await cli('run', 'examples/dataset/visit.json', '{"key":"002"}', ...args)
  assert.deepEqual(visit, { hall: '西馆', open: 'false', price: '0' })
  console.log(JSON.stringify({ notes, visit }, null, 2))
} finally {
  await rm(dir, { recursive: true, force: true })
}
