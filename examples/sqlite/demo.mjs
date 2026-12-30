import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { libraryImage } from './sample.mjs'

const dir = await mkdtemp(join(tmpdir(), 'any2mcp-sqlite-'))
const books = join(dir, 'library.sqlite')
const halls = 'examples/dataset/halls.tsv'
const cli = async (...args) =>
  JSON.parse(
    (
      await promisify(execFile)(process.execPath, [
        'dist/cli.js',
        ...args,
        '--tools',
        join(dir, 'tools'),
      ])
    ).stdout,
  )
try {
  await writeFile(books, await libraryImage())
  const report = await cli(
    'learn-dataset',
    books,
    '--name',
    'book_details',
    '--column',
    '书名',
    '--column',
    '页数',
    '--column',
    '价格',
  )
  assert.equal(report.authorization, 'none')
  assert.equal(report.format, 'sqlite')
  await cli('learn-dataset', books, '--name', 'book_hall', '--column', '展厅代码')
  await cli('learn-dataset', halls, '--name', 'hall_name', '--column', '馆名')
  const input = '{"key":"002"}'
  const details = await cli(
    'call',
    'book_details',
    input,
    '--allow-dataset',
    books,
    '--only',
    'book_details',
  )
  assert.deepEqual(details, { value_1: '海风', value_2: '200', value_3: '18.75' })
  const hall = await cli(
    'pipe',
    'book_hall.value',
    'hall_name.key',
    input,
    '--allow-dataset',
    books,
    '--allow-dataset',
    halls,
    '--only',
    'book_hall',
    '--only',
    'hall_name',
  )
  assert.deepEqual(hall, { value: '西馆' })
  console.log(JSON.stringify({ format: report.format, rows: report.rows, details, hall }, null, 2))
} finally {
  await rm(dir, { recursive: true, force: true })
}
