import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { parseArgs, promisify } from 'node:util'

const run = promisify(execFile)
const exclusive = { mode: 0o600, flag: 'wx' }
const apps = [
  {
    name: 'Scientific',
    upstream: 'vassilismin/macos-scientific-calculator/aea4164daaf0da7e0beb1db593829657431daec2',
    files: {
      LICENSE: '6391bd8a1e5379ce49279dcc65514c5818a3be273cdb1e2d39d5b9ed5a56f17f',
      'Calculator.swift': 'cbb9fc0cd7fc2d0de499bc5f03be84569c82ff14e81812da235ea771d26bcfc8',
      'CalculatorApp.swift': 'b7f22bf5f9088dd25ca78e9f662bd415b5e45b7456fe7c251722c55d24decb1a',
      'ContentView.swift': 'd312f344d568973595772f874b2392ed1ecb17af75398f4e8297fe3499967a69',
      'Views/ButtonGridView.swift':
        '281f8a090778cf0cbdfaa7e453d5807d4ef46ca46d2967bdfade7fa2dc6ca1af',
      'Views/CalculatorButtonView.swift':
        'eafb280a37d7d980176b2c89efac7efa0b072b892fb3df45e6021781ec96c633',
      'Views/DisplayView.swift': 'bd148acb825da68309c867e73311e73164961736d3305b2067d2c319d00c83e5',
      'Views/HistoryView.swift': '975da5f1040fbf774262885051376728b36f77c73b806a65f56873c186102b39',
    },
  },
  {
    name: 'PriceProfit',
    upstream: 'zakras030997-byte/anodhas-price-profit/1d018050ade92260d65d95bb468689c4b1a3ebc1',
    files: {
      LICENSE: 'aae6a2ecab58c6530e382b5872e42ae4a95a83b9f35785c0db7fa9bd525c7dfa',
      'Sources/App.swift': 'feb1278464dc894936dc7a0d08174f84f53d9ba7a637bdb4d6028a94f2e02f4a',
      'Sources/Calculation.swift':
        '7fe6237aede263f7cd2fcf8d1fa878e67c6c8a83999298912972002c8bfb63ab',
    },
  },
]

// PriceProfit alone stores the previous calculation in UserDefaults. Explicitly
// scope those two methods to this process. No UI or calculation code is supplied.
const preferences = `// Local test target only. Resolve unqualified UserDefaults in this module
// to a per-process in-memory store, never to the user's persistent defaults.
import Foundation

final class UserDefaults {
    static let standard = UserDefaults()
    private var memory: [String: Data] = [:]
    func data(forKey key: String) -> Data? { memory[key] }
    func set(_ value: Data, forKey key: String) { memory[key] = value }
}
`

async function retrieve(base, name) {
  const { stdout } = await run(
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
      '65536',
      'https://raw.githubusercontent.com/' + base + '/' + name,
    ],
    { encoding: 'buffer', timeout: 35000, maxBuffer: 65536 },
  )
  return stdout
}
async function local(file) {
  const st = await lstat(file)
  if (!st.isFile() || st.size < 1 || st.size > 65536) throw new Error('Invalid source file')
  return readFile(file)
}
async function write(file, bytes) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  await writeFile(file, bytes, exclusive)
}
async function absent(path) {
  if (
    await lstat(path).catch((e) => {
      if (e.code === 'ENOENT') return null
      throw e
    })
  )
    throw new Error('Destination exists: ' + path)
}
async function build(root, app, data, scratch) {
  const { name } = app
  const target = join(root, name + '.app')
  const contents = join(target, 'Contents')
  const binary = join(contents, 'MacOS', name)
  await mkdir(target, { mode: 0o700 })
  await mkdir(dirname(binary), { recursive: true, mode: 0o700 })
  const id = 'org.any2mcp.test.' + name.toLowerCase() + '.p' + randomUUID().replaceAll('-', '')
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${id}</string>
<key>CFBundleName</key><string>${name}</string>
<key>CFBundleExecutable</key><string>${name}</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSPrincipalClass</key><string>NSApplication</string>
</dict></plist>
`
  await write(join(contents, 'Info.plist'), plist)
  await write(join(contents, 'Resources', 'LICENSE'), data.get(name + '/LICENSE'))
  // Compile only a private snapshot of the already verified in-memory bytes.
  const paths = []
  for (const file of Object.keys(app.files).filter((f) => f.endsWith('.swift'))) {
    const copy = join(scratch, name, file)
    await write(copy, data.get(name + '/' + file))
    paths.push(copy)
  }
  if (name === 'PriceProfit') {
    const file = join(scratch, name, 'SessionPreferences.swift')
    await write(file, preferences)
    await write(join(root, 'SessionPreferences.swift'), preferences)
    paths.push(file)
  }
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64'
  await run(
    '/usr/bin/swiftc',
    [
      '-parse-as-library',
      '-target',
      arch + '-apple-macosx14.0',
      '-module-cache-path',
      join(scratch, 'cache'),
      ...paths,
      '-o',
      binary,
    ],
    {
      cwd: scratch,
      env: { PATH: '/usr/bin:/bin', HOME: scratch, TMPDIR: scratch },
      timeout: 150000,
    },
  )
  return target
}
async function main() {
  const {
    values: { out, verify, build: compile },
  } = parseArgs({
    options: { out: { type: 'string' }, verify: { type: 'boolean' }, build: { type: 'boolean' } },
  })
  if (!out)
    throw new Error(
      'Usage: node examples/desktop-live/fetch.mjs --out <folder> [--verify] [--build]',
    )
  if (compile && (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch)))
    throw new Error('Build requires macOS and Swift')
  const root = resolve(out)
  if (!verify) await absent(root)
  if (compile) {
    for (const app of apps) await absent(join(root, app.name + '.app'))
    await absent(join(root, 'SessionPreferences.swift'))
  }
  const checked = new Map()
  for (const { name, upstream, files } of apps) {
    for (const [file, digest] of Object.entries(files)) {
      const relative = name + '/' + file
      const bytes = verify ? await local(join(root, relative)) : await retrieve(upstream, file)
      if (createHash('sha256').update(bytes).digest('hex') !== digest)
        throw new Error('Digest mismatch: ' + relative)
      checked.set(relative, bytes)
    }
  }
  if (!verify) {
    await mkdir(dirname(root), { recursive: true, mode: 0o700 })
    await mkdir(root, { mode: 0o700 })
    for (const [file, bytes] of checked) await write(join(root, file), bytes)
  }
  const result = { directory: root, verified: [...checked.keys()], apps: {} }
  if (compile) {
    const scratch = await mkdtemp(join(root, '.compile-'))
    try {
      for (const app of apps) result.apps[app.name] = await build(root, app, checked, scratch)
      result.preferences = 'PriceProfit only: in-memory UserDefaults via SessionPreferences.swift'
    } finally {
      await rm(scratch, { recursive: true, force: true })
    }
  }
  console.log(JSON.stringify(result, null, 2))
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
