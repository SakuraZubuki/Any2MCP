import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, copyFile, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
if (!manifest.private || manifest.name !== 'any2mcp' || !process.env.npm_execpath)
  throw new Error('Use npm run pack:local in the Any2MCP source checkout.')
const tmp = await mkdtemp(join(tmpdir(), 'any2mcp-package-'))
const hash = (data) => createHash('sha256').update(data).digest('hex')
try {
  // Emit into a fresh staging area. Do not include earlier builds, generated tool
  // catalogs, journal records, test evidence, local configuration or npm scripts.
  const staging = join(tmp, 'package')
  await mkdir(join(staging, 'examples', 'desktop'), { recursive: true })
  execFileSync(
    process.execPath,
    [
      join(root, 'node_modules/typescript/bin/tsc'),
      '-p',
      join(root, 'tsconfig.json'),
      '--outDir',
      join(staging, 'dist'),
    ],
    { cwd: root, stdio: 'inherit' },
  )
  const { name, version, description, license, engines, bin, dependencies } = manifest
  const runtime = {
    name,
    version,
    description,
    license,
    private: true,
    type: 'module',
    engines,
    bin,
    dependencies,
  }
  await writeFile(join(staging, 'package.json'), JSON.stringify(runtime, null, 2) + '\n')
  await copyFile(
    join(root, 'examples/desktop/MeasureDesk.swift'),
    join(staging, 'examples/desktop/MeasureDesk.swift'),
  )
  // Only the interactive client and its stdio helper. The checkout's model
  // launcher, weights and local demos are not part of a portable install.
  const interactive = ['examples/live/connect.mjs', 'examples/live/ask.mjs']
  await mkdir(join(staging, 'examples/live'), { recursive: true })
  for (const file of interactive) await copyFile(join(root, file), join(staging, file))
  await mkdir(join(staging, 'runtime/macos'), { recursive: true })
  await copyFile(
    join(root, 'runtime/macos/Session.swift'),
    join(staging, 'runtime/macos/Session.swift'),
  )
  await mkdir(join(staging, 'runtime/linux'), { recursive: true })
  await copyFile(join(root, 'runtime/linux/Inspect.py'), join(staging, 'runtime/linux/Inspect.py'))
  await copyFile(join(root, 'runtime/linux/Session.py'), join(staging, 'runtime/linux/Session.py'))
  await copyFile(join(root, 'LICENSE'), join(staging, 'LICENSE'))
  await copyFile(join(root, 'docs/installation.md'), join(staging, 'README.md'))
  const [archive] = JSON.parse(
    execFileSync(
      process.execPath,
      [process.env.npm_execpath, 'pack', '--json', '--ignore-scripts', '--pack-destination', tmp],
      { cwd: staging, encoding: 'utf8' },
    ),
  )
  const required = [
    ...interactive,
    'runtime/macos/Session.swift',
    'runtime/linux/Session.py',
    'runtime/linux/Inspect.py',
    'package.json',
    'LICENSE',
    'README.md',
    'examples/desktop/MeasureDesk.swift',
    'dist/cli.js',
  ]
  const paths = archive.files.map((f) => f.path)
  if (
    !required.every((p) => paths.includes(p)) ||
    paths.some((p) => !required.includes(p) && !/^dist\/[a-zA-Z0-9_/-]+\.(?:js|d\.ts)$/.test(p))
  )
    throw new Error('Unexpected package contents')
  const bytes = await readFile(join(tmp, archive.filename))
  const sha256 = hash(bytes)
  const dest = join(root, 'releases', name + '-' + version + '-' + sha256.slice(0, 12) + '.tgz')
  await mkdir(join(root, 'releases'), { recursive: true, mode: 0o700 })
  try {
    await writeFile(dest, bytes, { mode: 0o600, flag: 'wx' })
  } catch (e) {
    if (e.code !== 'EEXIST' || hash(await readFile(dest)) !== sha256) throw e
  }
  console.log(
    JSON.stringify(
      { file: dest, sha256, bytes: bytes.length, files: paths.length, private: true },
      null,
      2,
    ),
  )
} finally {
  await rm(tmp, { recursive: true, force: true })
}
