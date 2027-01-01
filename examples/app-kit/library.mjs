// Metadata only. Each disposable state directory owns a separate Calibre library.
// https://manual.calibre-ebook.com/generated/en/calibredb.html
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, realpath } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { promisify } from 'node:util'

const run = promisify(execFile)
const executable = '/usr/bin/calibredb'
const library = ['--with-library', 'library']
const read = ['list', ...library, '--for-machine', '--fields', 'title,authors']
const env = { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }

// Query the real database independently of the generated tool's acknowledgement.
async function list(state) {
  assert.ok(state.startsWith('/tmp/') && (await realpath(state)) === state)
  const { stdout } = await run(executable, read, {
    cwd: state,
    env: { ...env, HOME: state },
    timeout: 15000,
    maxBuffer: 512 * 1024,
  })
  const books = JSON.parse(stdout)
  assert.ok(Array.isArray(books))
  const ids = new Set()
  for (const book of books) {
    assert.deepEqual(Object.keys(book).sort(), ['authors', 'id', 'title'])
    assert.ok(Number.isSafeInteger(book.id) && book.id > 0 && !ids.has(book.id))
    ids.add(book.id)
    assert.ok(typeof book.title === 'string' && typeof book.authors === 'string')
  }
  return books
    .sort((a, b) => a.id - b.id)
    .map(({ id, title, authors }) => ({ recordId: String(id), fields: { title, author: authors } }))
}

export async function withLibrary(action) {
  assert.equal(process.platform, 'linux')
  assert.notEqual(process.getuid(), 0)
  await access('/.dockerenv')
  assert.ok(
    Object.keys(networkInterfaces()).every((name) => name === 'lo'),
    'Use --network none',
  )
  const { stdout } = await run('/usr/bin/dpkg-query', ['-W', '-f=${Version}', 'calibre'], {
    env,
    timeout: 3000,
  })
  const inputs = [
    { title: 'Blue Hill', author: 'Ava Turner' },
    { title: '山谷晨雾', author: '顾溪' },
    { title: 'Glass Meridian', author: 'Mira Vale' },
    { title: '白鹭航线', author: '韩澈' },
    { title: 'Harbour Map 5', author: 'Eli Pike' },
  ]
  const recipe = {
    app: 'Calibre',
    revision: stdout.trim(),
    executable,
    read: [...read],
    format: 'json',
    idField: 'id',
    action: {
      id: 'catalog_book',
      description: '在临时书库中添加一条仅含书名和作者的书目记录。',
      fields: { title: 'text', author: 'text' },
    },
    examples: inputs.slice(0, 3).map((args) => ({
      args,
      argv: ['add', '--empty', ...library, '--title', args.title, '--authors', args.author],
    })),
    lookup: {
      name: 'find_books',
      description: '按书名或作者精确查询临时书库中的书目。',
      fields: ['title', 'author'],
    },
    edit: {
      name: 'rename_book',
      description: '根据查询返回的书目编号和版本修改书名。',
      field: 'title',
      examples: ['Blue Ridge', '山谷晚霞', 'Crystal Meridian'].map((value) => ({
        value,
        argv: ['set_metadata', ...library, { recordId: true }, '--field', 'title:' + value],
      })),
    },
  }
  return action({ recipe, inputs, list, renames: ['白鹭归航', 'Harbour Map 6'] })
}
