import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'

// Only the reviewed pages and their named stylesheets are fetched. No crawling,
// redirect following, HTML rewriting or execution of the downloaded files.
const sites = [
  {
    local: '',
    project: 'mdn/learning-area/21973263ba859ff3477919087b488157f9d618a6',
    directory: 'html/introduction-to-html/navigation-menu-marked-up',
    files: {
      LICENSE: '36ffd9dc085d529a7e60e1276d73ae5a030b020313e6c5408593a6ae2af39673',
      'index.html': '35860e718cd4dc10b13706e6dd22a20842b042e61fb16f4bd7359bb033dc113b',
      'pictures.html': 'a8ca228fa25c6c5b34d06f8dcde817a48b03fc4fcd59075760ffba694ebdd1e0',
      'projects.html': '86339182e1020d076500f555aa6ef7dde6c6cfa124b3723682576df70960076e',
      'social.html': '4d3f3c9906f21cfd26d02be454c2100a965647eac332505b67c668b8833aae4e',
    },
  },
  {
    local: 'cat/',
    project: 'mdn/dom-examples/482bdd4e805ba5f683d3817af531b8250d179e3f',
    directory: 'view-transitions/mpa-homepage',
    files: {
      LICENSE: '36ffd9dc085d529a7e60e1276d73ae5a030b020313e6c5408593a6ae2af39673',
      'index.html': 'fa03f70dd31e5127afc17efafde8a493763a164d7c0f909af51108a1bf017c7f',
      'hobbies.html': '07603bcb9b29c94de685d3c7ed31b77f772bcda21e6f60ac387a0e80db8c05d8',
      'style.css': 'b91b07cc518ce15f612de76ca2ab255b3c9902ebc1c3b6e68e7f12dce4bf37d5',
      'index.css': '8878ae3c363ba15b0dc9001b59e0ad997e122906b1cbdff352e634311209470d',
      'hobbies.css': '5f5187e1662b51ac8265005b036e55718d48b1df14fc20a5ba79c5d37b082939',
    },
  },
]
const base = 'https://raw.githubusercontent.com/'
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
  if (!out) throw new Error('Usage: node examples/navigation/fetch.mjs --out <folder> [--verify]')
  const root = resolve(out)
  const existing = await lstat(root).catch((e) => {
    if (e.code !== 'ENOENT') throw e
    return null
  })
  if (verify && !existing?.isDirectory()) throw new Error('Expected a local directory')
  if (!verify && existing) throw new Error('Choose a new directory or use --verify')
  const checked = new Map()
  for (const { local, project, directory, files } of sites) {
    if (verify && local && !(await lstat(resolve(root, local))).isDirectory())
      throw new Error('Invalid site directory')
    for (const [name, hash] of Object.entries(files)) {
      const path = project + '/' + (name === 'LICENSE' ? '' : directory + '/') + name
      const file = local + name
      const bytes = verify ? await localFile(resolve(root, file)) : await fetchFile(path)
      if (createHash('sha256').update(bytes).digest('hex') !== hash)
        throw new Error('Digest mismatch for ' + file)
      checked.set(file, bytes)
    }
  }
  if (!verify) {
    await mkdir(dirname(root), { recursive: true, mode: 0o700 })
    for (const { local } of sites) await mkdir(resolve(root, local), { mode: 0o700 })
    for (const [file, bytes] of checked)
      await writeFile(resolve(root, file), bytes, { mode: 0o600, flag: 'wx' })
  }
  console.log(JSON.stringify({ directory: root, verified: [...checked.keys()] }, null, 2))
}
main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
