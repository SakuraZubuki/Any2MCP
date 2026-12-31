import { execFile } from 'node:child_process'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { locate } from '../../dist/office/engine.js'

export const referenceRows = Object.freeze(
  [
    ['id', 'item', 'width', 'count'],
    ['001', '纸箱', 12.5, 3],
    ['002', 'Blue panel', 9.125, 21],
    ['003', 'Rack', 42, 9],
  ].map(Object.freeze),
)

// Optional, independent producer only. No arguments, user paths or user files.
export async function referenceWorkbook() {
  if (process.platform !== 'darwin') throw new Error('ODS_REFERENCE_UNAVAILABLE')
  const app = await locate()
  if (!app || !app.supports('calc', 'Text - txt - csv (StarCalc)', 'calc8'))
    throw new Error('ODS_REFERENCE_FILTER')
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-ods-'))
  try {
    const dir = await realpath(root)
    const csv = join(dir, 'catalog.csv')
    await writeFile(csv, referenceRows.map((row) => row.join(',')).join('\n') + '\n', {
      mode: 0o600,
      flag: 'wx',
    })
    await promisify(execFile)(
      '/usr/bin/sandbox-exec',
      [
        '-p',
        '(version 1)(allow default)(deny network*)',
        app.executable,
        '-env:UserInstallation=' + pathToFileURL(join(dir, 'profile')).href,
        '--headless',
        '--nologo',
        '--norestore',
        '--nodefault',
        '--infilter=Text - txt - csv (StarCalc):44,34,76,1,1/2/2/2/3/1/4/1,1033,false,false,false,false,false,0,false,false,false',
        '--convert-to',
        'ods:calc8',
        '--outdir',
        dir,
        csv,
      ],
      {
        cwd: dir,
        shell: false,
        timeout: 15000,
        killSignal: 'SIGKILL',
        maxBuffer: 128 * 1024,
        env: {
          HOME: dir,
          TMPDIR: dir + '/',
          XDG_CACHE_HOME: join(dir, 'cache'),
          XDG_CONFIG_HOME: join(dir, 'config'),
          XDG_DATA_HOME: join(dir, 'data'),
          PATH: '/usr/bin:/bin',
          LANG: 'en_US.UTF-8',
          LC_ALL: 'en_US.UTF-8',
        },
      },
    )
    return await readFile(join(dir, 'catalog.ods'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
