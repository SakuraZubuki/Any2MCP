import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'

// Demos use the same offline checks as the user-facing --verify command.
export function verifySource(example, dir) {
  const script = fileURLToPath(new URL(`../${example}/fetch.mjs`, import.meta.url))
  execFileSync(process.execPath, [script, '--out', dir, '--verify'])
}

// The six entry points supply reviewed commits, filenames and digests. Neither
// acquisition nor offline verification evaluates the contents of these files.
async function download(path, limit, retry) {
  const { stdout } = await promisify(execFile)(
    'curl',
    [
      '--disable',
      '--proto',
      '=https',
      '--fail',
      '--silent',
      '--show-error',
      ...(retry ? ['--retry', '1'] : []),
      '--connect-timeout',
      '10',
      '--max-time',
      '30',
      '--max-filesize',
      String(limit),
      'https://raw.githubusercontent.com/' + path,
    ],
    { encoding: 'buffer', timeout: retry ? 65000 : 35000, maxBuffer: limit },
  )
  return stdout
}

export async function fetchSamples(example, sites, { limit = 16384, retry = false } = {}) {
  try {
    const {
      values: { out, verify },
    } = parseArgs({ options: { out: { type: 'string' }, verify: { type: 'boolean' } } })
    if (!out) throw new Error(`Usage: node examples/${example}/fetch.mjs --out <folder> [--verify]`)
    const root = resolve(out)
    const explore = example === 'explore'
    const existing = await lstat(root).catch((e) => {
      if (e.code !== 'ENOENT' || (verify && explore)) throw e
      return null
    })
    if (verify && !existing?.isDirectory())
      throw new Error(explore ? 'EXPLORE_SOURCE_FOLDER' : 'Expected a local directory')
    if (!verify && existing)
      throw new Error(
        explore
          ? 'Output already exists. Choose a new folder or use --verify.'
          : 'Choose a new directory or use --verify',
      )

    const checked = new Map()
    for (const { project, directory, local = '', files } of sites) {
      if (verify && local && !(await lstat(resolve(root, local))).isDirectory())
        throw new Error(explore ? 'EXPLORE_SOURCE_FOLDER' : 'Invalid site directory')
      for (const [name, digest] of Object.entries(files)) {
        const file = local + name
        let bytes
        if (verify) {
          const path = resolve(root, file)
          const info = await lstat(path)
          if (!info.isFile() || !info.size || info.size > limit)
            throw new Error(explore ? 'EXPLORE_SOURCE_FILE' : 'Invalid file')
          bytes = await readFile(path)
        } else {
          const folder = directory && name !== 'LICENSE' ? directory + '/' : ''
          bytes = await download(project + '/' + folder + name, limit, retry)
        }
        if (createHash('sha256').update(bytes).digest('hex') !== digest)
          throw new Error('Digest mismatch for ' + file)
        checked.set(file, bytes)
      }
    }

    // Verify every file before creating a new directory. Never overwrite a copy.
    if (!verify) {
      await mkdir(dirname(root), { recursive: true, mode: 0o700 })
      await mkdir(root, { mode: 0o700 })
      for (const { local } of sites) if (local) await mkdir(resolve(root, local), { mode: 0o700 })
      for (const [file, bytes] of checked)
        await writeFile(resolve(root, file), bytes, { mode: 0o600, flag: 'wx' })
    }
    console.log(JSON.stringify({ directory: root, verified: [...checked.keys()] }, null, 2))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
