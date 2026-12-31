import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'

// Keep the unmodified upstream files out of the package. No downloaded code
// is evaluated by either the acquisition step or the offline verification.
const base =
  'https://raw.githubusercontent.com/khdxsohee/scribble/02e283e91085338039735f2c9da73dc1dc17450b/'
const files = {
  LICENSE: 'b0f3d99ac5db555b88f87a41dd36213b3e7cef96ce8a850996bbd547416f687d',
  'index.html': '7422c6213ef0c24ed4608bd71bb85a49e2160b191df469ff1e65d2d8d3fac14b',
  'style.css': 'ca25edbca214d904da1e43805830b87a581ecdffe9e899375284af52eb57d533',
  'script.js': 'e9f3e7f81b5bfc7653bb75b59ad5ddff6e1718355468fa4d8d894dcf4aa020de',
}
const limit = 8192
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
      '--retry',
      '1',
      '--connect-timeout',
      '10',
      '--max-time',
      '30',
      '--max-filesize',
      String(limit),
      base + path,
    ],
    { encoding: 'buffer', timeout: 65000, maxBuffer: limit },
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
  if (!out) throw new Error('Usage: node examples/documents/fetch.mjs --out <folder> [--verify]')
  const root = resolve(out)
  const existing = await lstat(root).catch((e) => {
    if (e.code !== 'ENOENT') throw e
    return null
  })
  if (verify && !existing?.isDirectory()) throw new Error('Expected a local directory')
  if (!verify && existing) throw new Error('Choose a new directory or use --verify')
  const checked = new Map()
  for (const [file, hash] of Object.entries(files)) {
    const bytes = verify ? await localFile(resolve(root, file)) : await fetchFile(file)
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
