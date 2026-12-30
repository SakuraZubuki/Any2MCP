import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { libraryProject } from './project.mjs'
import { startLibrary } from './service.mjs'

const dir = await mkdtemp(join(tmpdir(), 'any2mcp-rpc-'))
const app = await startLibrary()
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
  const { report, authorization } = await cli(
    'import-rpc',
    'examples/rpc/openrpc.json',
    '--url',
    app.url,
    '--method',
    'lookupBook',
    '--method',
    'lookupHall',
    '--method',
    'formatTitle',
  )
  assert.equal(authorization, 'none')
  assert.equal(app.requests.length, 0)
  const grants = (...names) => [
    '--allow-origin',
    app.origin,
    ...names.flatMap((name) => ['--allow-rpc', name, '--only', name]),
  ]
  const input = '{"code":"002"}'
  const book = await cli('call', 'lookupBook', input, ...grants('lookupBook'))
  const hall = await cli(
    'pipe',
    'lookupBook.hall',
    'lookupHall.code',
    input,
    ...grants('lookupBook', 'lookupHall'),
  )
  const formatted = await cli(
    'call',
    'formatTitle',
    JSON.stringify({ style: 'book', title: book.title }),
    ...grants('formatTitle'),
  )
  assert.deepEqual(book, { title: '海风', hall: 'H-20' })
  assert.deepEqual(hall, { name: '西馆' })
  assert.deepEqual(formatted, { formatted: '《海风》' })
  assert.deepEqual(
    app.requests.map((req) => req.params),
    [{ code: '002' }, { code: '002' }, ['H-20'], ['海风', 'book']],
  )
  const project = join(dir, 'project.json')
  await writeFile(project, JSON.stringify(await libraryProject(app.url)))
  const inferred = await cli(
    'generate',
    project,
    '--out',
    join(dir, 'bundle'),
    '--confirm-samples',
    ...grants('lookupBook', 'lookupHall'),
  )
  assert.equal(inferred.verification.passed, 3)
  assert.deepEqual(
    inferred.plan.steps.map((step) => step.tool),
    ['lookupBook', 'lookupHall'],
  )
  console.log(
    JSON.stringify(
      {
        report,
        book,
        hall,
        formatted,
        generated: inferred.plan,
        verified: inferred.verification.passed,
      },
      null,
      2,
    ),
  )
} finally {
  await app.close()
  await rm(dir, { recursive: true, force: true })
}
