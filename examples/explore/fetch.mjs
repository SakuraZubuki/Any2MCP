import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'

// Optional offline test subjects. URLs and exact reviewed bytes are fixed.
// This script neither imports the downloaded files nor starts a browser.
const tools = 'simonw/tools/d1d2f4265983fe761bfacbbbd808e1bbb8b1fc47'
const learning = 'mdn/learning-area/21973263ba859ff3477919087b488157f9d618a6'
const notes = learning + '/javascript/apis/client-side-storage/indexeddb/notes'
const files = [
  [tools, 'LICENSE', 'c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4'],
  [tools, 'text-diff.html', 'f4c92cab0a29381a82fad2d9b5c6a054ba2e4a941d763a0faf5546f30785bcd4'],
  [
    tools,
    'text-indentation.html',
    '9e96b17c2db9866ddaf0baeb706f54d4208ccd31817a51a3b07484663489ceef',
  ],
  [tools, 'transfer-time.html', '38c0a113a14ecfe0e93d4e2bad0d7b7d090bf09c4507897fd8cea7a4663d4a92'],
  [learning, 'LICENSE', '36ffd9dc085d529a7e60e1276d73ae5a030b020313e6c5408593a6ae2af39673'],
  [notes, 'index.html', '984f6d2d1d5a60d0e362d8e99ba8c5017a07786af6418d19a57a3451b275cdce'],
  [notes, 'index.js', '31563079906327c3f30838e010dbaf751eb5f3c689675b9f72edbcfeb0551231'],
  [notes, 'style.css', '93115e3cb5a55e1d6e82f57cda54a685ba22b1a4943549524ff6c45043ef00ca'],
]

const limit = 64 * 1024
async function fetchAsset(base, name) {
  const url = 'https://raw.githubusercontent.com/' + base + '/' + name
  const { stdout } = await promisify(execFile)(
    'curl',
    [
      '--disable',
      '--proto',
      '=https',
      '--fail',
      '--silent',
      '--show-error',
      '--connect-timeout',
      '10',
      '--max-time',
      '30',
      '--max-filesize',
      String(limit),
      url,
    ],
    { encoding: 'buffer', timeout: 35000, maxBuffer: limit },
  )
  return stdout
}
async function localAsset(path) {
  const info = await lstat(path)
  if (!info.isFile() || !info.size || info.size > limit) throw new Error('EXPLORE_SOURCE_FILE')
  return readFile(path)
}
async function main() {
  const {
    values: { out, verify },
  } = parseArgs({ options: { out: { type: 'string' }, verify: { type: 'boolean' } } })
  if (!out) throw new Error('Usage: node examples/explore/fetch.mjs --out <folder> [--verify]')
  const root = resolve(out)
  if (
    !verify &&
    (await lstat(root).catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return null
    }))
  )
    throw new Error('Output already exists. Choose a new folder or use --verify.')
  if (
    verify &&
    (!(await lstat(root)).isDirectory() || !(await lstat(join(root, 'mdn'))).isDirectory())
  )
    throw new Error('EXPLORE_SOURCE_FOLDER')
  const checked = new Map()
  for (const [base, name, digest] of files) {
    const file = base === tools ? name : 'mdn/' + name
    const bytes = verify ? await localAsset(join(root, file)) : await fetchAsset(base, name)
    if (createHash('sha256').update(bytes).digest('hex') !== digest)
      throw new Error('Digest mismatch for ' + file)
    checked.set(file, bytes)
  }
  if (!verify) {
    await mkdir(resolve(root, '..'), { recursive: true, mode: 0o700 })
    await mkdir(root, { mode: 0o700 })
    await mkdir(join(root, 'mdn'), { mode: 0o700 })
    for (const [file, bytes] of checked)
      await writeFile(join(root, file), bytes, { mode: 0o600, flag: 'wx' })
  }
  console.log(JSON.stringify({ directory: root, verified: [...checked.keys()] }, null, 2))
}
main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
