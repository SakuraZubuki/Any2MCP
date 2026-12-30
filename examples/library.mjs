import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { learnedLab, demonstration } from './demo.mjs'
import { library } from './table/serve.mjs'
import { call, withClient } from '../dist/client.js'
import { loadTools } from '../dist/capability.js'
import { suggestWorkflow } from '../dist/workflows/suggest.js'

const cli = async (...args) =>
  JSON.parse((await promisify(execFile)(process.execPath, ['dist/cli.js', ...args])).stdout)
export async function bookDemo() {
  const { apps, dir, cleanup } = await learnedLab()
  try {
    const books = await library()
    const root = await mkdtemp(join(tmpdir(), 'any2mcp-books-')).catch((e) => {
      books.close()
      throw e
    })
    try {
      const workflow = join(root, 'save-book.json')
      const writeJournal = join(root, 'requests')
      const learned = await cli(
        'learn-table',
        books.origin,
        '--key',
        '编号',
        '--name',
        'find_book',
        '--caption',
        '馆藏目录',
        '--tools',
        dir,
      )
      assert.equal(learned.key, 'column_1')
      assert.equal(learned.columns[1].alias, 'column_2')
      const manifest = (await loadTools(dir)).find((t) => t.name === 'find_book')
      assert.doesNotMatch(JSON.stringify(manifest), /沿河散步|BK-013|东馆/)
      const readArgs = ['--tools', dir, '--allow-origin', books.origin, '--only', 'find_book']
      const check = await cli('verify', 'examples/verification/book.json', ...readArgs)
      assert.equal(check.summary.passed, 1)
      const flags = [
        ...readArgs,
        '--allow-origin',
        apps.notebook,
        '--allow-write',
        'save_note',
        '--only',
        'save_note',
        '--write-journal',
        writeJournal,
      ]
      const source = 'examples/suggestions/book.json'
      const req = JSON.parse(await readFile(source, 'utf8'))
      const policy = {
        allowOrigin: [books.origin, apps.notebook],
        allowWrite: ['save_note'],
        only: ['find_book', 'save_note'],
        writeJournal,
      }
      await withClient(dir, policy, async (client) => {
        for (const output of ['missing_column', undefined]) {
          const invalid = structuredClone(req)
          invalid.via[0].output = output
          await assert.rejects(suggestWorkflow(client, invalid), /INVALID_VIA/)
        }
      })
      await cli('suggest', source, '--out', workflow, ...flags)
      const document = JSON.parse(await readFile(workflow, 'utf8'))
      assert.deepEqual(
        document.steps.map((s) => s.tool),
        ['find_book', 'save_note'],
      )
      assert.equal(document.steps[1].args.title, 'find_book.column_2')
      assert.equal((await apps.read()).length, 1)
      const invoke = async (input) =>
        withClient(dir, { ...policy, workflow: [workflow] }, async (c) => {
          assert.deepEqual(
            (await c.listTools()).tools.map((t) => t.name),
            ['save_book'],
          )
          return call(c, 'save_book', input)
        })
      const first = { code: 'BK-013', requestId: randomUUID() }
      const submitted = await invoke(first)
      const retry = await invoke(first)
      const second = await invoke({ code: 'BK-051', requestId: randomUUID() })
      assert.deepEqual(submitted, { confirmed: '沿河散步', delivery: 'submitted' })
      assert.deepEqual(retry, { confirmed: '沿河散步', delivery: 'prior_confirmation' })
      assert.deepEqual(second, { confirmed: '城市里的种子', delivery: 'submitted' })
      const titles = (await apps.read()).map((n) => n.title)
      assert.deepEqual(titles, [demonstration, '沿河散步', '城市里的种子'])
      assert.equal(apps.state.reads, 0)
      return {
        exposed: 'save_book',
        verifiedSamples: check.summary.passed,
        deliveries: [submitted.delivery, retry.delivery, second.delivery],
        newNotes: titles.slice(1),
      }
    } finally {
      books.close()
      await rm(root, { recursive: true, force: true })
    }
  } finally {
    await cleanup()
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await bookDemo(), null, 2))
