import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
export const pinned = {
  'index.html': 'd84724f9a3b5de3a6cf87b79d3efda1156663e964bba4e43f18b3755fee2ff36',
  'index.css': 'd7ebcb5a6adfe097c9c355e9a2548eacf000e3c70b061346b5550617dfacc3fe',
  'base.css': '5c67ddc771b558bc07b58695c9c4b7f663d2ba813edb4810341799c47ba0822d',
  'js/director.js': '14865b5da5286e38fee44584f0eaa228f16e66d34829e1d53ab593c61fe98cac',
  'js/bundle.js': '0e639b342c23262b71c7f41d353aa7d16a69ea0563ceeda1ab7f04beb870b07b',
}
export async function todoFiles(root, download = false) {
  const files = new Map()
  for (const [name, hash] of Object.entries(pinned)) {
    const path = join(root, name)
    let data = await readFile(path).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    const missing = !data
    if (!data) {
      if (!download)
        throw new Error('Prepare the approved TodoMVC files with npm run benchmark:web first.')
      const url = 'https://demo.playwright.dev/todomvc/' + (name === 'index.html' ? '' : name)
      const r = await promisify(execFile)('curl', ['-q', '-fsS', '--max-time', '45', url], {
        encoding: 'buffer',
        maxBuffer: 2048000,
      })
      data = r.stdout
    }
    if (createHash('sha256').update(data).digest('hex') !== hash)
      throw new Error('Changed upstream file: ' + name + '. Review before updating pins.')
    if (missing) {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, data, { flag: 'wx' })
    }
    files.set('/' + name, data)
  }

  return files
}
