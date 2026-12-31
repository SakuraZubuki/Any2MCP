import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'

const run = promisify(execFile)
const { values } = parseArgs({ options: { out: { type: 'string' }, review: { type: 'boolean' } } })
if (process.platform !== 'darwin' || !values.out)
  throw new Error(
    'On macOS, run node examples/desktop-live/build.mjs --out <new directory> [--review]',
  )

const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64'
const root = resolve(values.out)
await mkdir(dirname(root), { recursive: true, mode: 0o700 })
await mkdir(root, { mode: 0o700 })
const scratch = await mkdtemp(join(root, '.compile-'))
const apps = {}
try {
  for (const name of values.review ? ['ReviewDesk'] : ['TitleLab', 'TripLedger']) {
    const app = join(root, name + '.app')
    const contents = join(app, 'Contents')
    const binary = join(contents, 'MacOS', name)
    const source = fileURLToPath(new URL('./fixtures/' + name + '.swift', import.meta.url))
    await mkdir(dirname(binary), { recursive: true, mode: 0o700 })
    const info = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>${name === 'TitleLab' ? 'zh_CN' : 'en'}</string>
  <key>CFBundleIdentifier</key><string>org.any2mcp.fixtures.${name}</string>
  <key>CFBundleName</key><string>${name}</string>
  <key>CFBundleExecutable</key><string>${name}</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
`
    await writeFile(join(contents, 'Info.plist'), info, { flag: 'wx', mode: 0o600 })
    await run(
      '/usr/bin/swiftc',
      [
        '-target',
        arch + '-apple-macosx14.0',
        '-module-cache-path',
        join(scratch, 'modules'),
        '-framework',
        'AppKit',
        ...(values.review ? ['-parse-as-library'] : []),
        source,
        '-o',
        binary,
      ],
      {
        env: { PATH: '/usr/bin:/bin', HOME: scratch, TMPDIR: scratch },
        timeout: 150000,
      },
    )
    await run('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', app], {
      timeout: 30000,
    })
    apps[name] = app
  }
} finally {
  await rm(scratch, { recursive: true, force: true })
}
console.log(JSON.stringify(apps, null, 2))
