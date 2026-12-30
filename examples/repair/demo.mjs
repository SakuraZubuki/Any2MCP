import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { cases, gallery, learnOriginal } from './gallery.mjs'

const app = await gallery()
try {
  await mkdir('.any2mcp', { recursive: true })
  const root = await mkdtemp('.any2mcp/gallery-')
  const current = join(root, 'current')
  const candidate = join(root, 'candidate')
  const request = join(root, 'cases.json')
  await learnOriginal(app.origin, current)
  await writeFile(request, JSON.stringify(cases(app.origin), null, 2) + '\n', {
    mode: 0o600,
    flag: 'wx',
  })
  app.state.modern = true
  const { stdout } = await promisify(execFile)(process.execPath, [
    'dist/cli.js',
    'repair',
    request,
    '--tools',
    current,
    '--out',
    candidate,
    '--allow-origin',
    app.origin,
    '--only',
    'lookup_work',
    '--only',
    'find_works',
  ])
  console.log(stdout.trim())
  console.log('node dist/cli.js diff ' + candidate + ' --tools ' + current)
} finally {
  app.close()
}
