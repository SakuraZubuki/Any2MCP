import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'

// Keep the unmodified upstream files out of the package. No downloaded code
// is evaluated by either the acquisition step or the offline verification.
const base =
  'https://raw.githubusercontent.com/mdn/dom-examples/482bdd4e805ba5f683d3817af531b8250d179e3f/'
const files = [
  ['LICENSE', '36ffd9dc085d529a7e60e1276d73ae5a030b020313e6c5408593a6ae2af39673'],
  [
    'htmldialogelement-basic/index.html',
    'e40d83af46a0e575b08f49fd95de3efe4f931bfbf3e575a799a67a3405646fe8',
  ],
]
const limit = 16384
async function fetchFile(path) {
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
      base + path,
    ],
    { encoding: 'buffer', timeout: 35000, maxBuffer: limit },
  )
  return stdout
}
async function localFile(file) {
  const info = await lstat(file)
  if (!info.isFile() || info.size < 1 || info.size > limit) throw new Error('Invalid file')
  return readFile(file)
}
async function main() {
  const {
    values: { out, verify },
  } = parseArgs({
    options: { out: { type: 'string' }, verify: { type: 'boolean' } },
  })
  if (!out) throw new Error('Usage: node examples/dialogs/fetch.mjs --out <folder> [--verify]')
  const root = resolve(out)
  const existing = await lstat(root).catch((e) => {
    if (e.code !== 'ENOENT') throw e
    return null
  })
  if (verify && !existing?.isDirectory()) throw new Error('Expected a local directory')
  if (!verify && existing) throw new Error('Choose a new directory or use --verify')
  const checked = new Map()
  for (const [path, hash] of files) {
    const file = path.split('/').at(-1)
    const bytes = verify ? await localFile(resolve(root, file)) : await fetchFile(path)
    if (createHash('sha256').update(bytes).digest('hex') !== hash)
      throw new Error('Digest mismatch for ' + file)
    checked.set(file, bytes)
  }
  if (!verify) {
    await mkdir(dirname(root), { recursive: true, mode: 0o700 })
    await mkdir(root, { mode: 0o700 })
    for (const [file, bytes] of checked)
      await writeFile(resolve(root, file), bytes, { mode: 0o600, flag: 'wx' })
  }
  console.log(JSON.stringify({ directory: root, verified: [...checked.keys()] }, null, 2))
}
main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
