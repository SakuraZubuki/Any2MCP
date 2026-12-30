import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import wabt from 'wabt'
import { call, withClient } from '../../dist/client.js'

const artifact = (path) => fileURLToPath(new URL(path, import.meta.url))

// The development-only WAT compiler is never used by the provider.
export async function compileWat(source) {
  const api = await wabt()
  const module = api.parseWat('example.wat', source)
  try {
    module.resolveNames()
    module.validate()
    return module.toBinary({ write_debug_names: false }).buffer
  } finally {
    module.destroy()
  }
}

export async function wasmDemo() {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-wasm-'))
  try {
    const tools = join(dir, 'tools')
    const file = join(dir, 'stock.wasm')
    await writeFile(file, await compileWat(await readFile(artifact('stock.wat'), 'utf8')), {
      flag: 'wx',
      mode: 0o600,
    })
    const name = 'available_units'
    const { stdout } = await promisify(execFile)(process.execPath, [
      artifact('../../dist/cli.js'),
      'learn-wasm',
      file,
      '--name',
      name,
      '--examples',
      artifact('examples.json'),
      '--confirm-wasm',
      '--tools',
      tools,
    ])
    const { exportName, parameters, candidates, training, heldOut, authorization } =
      JSON.parse(stdout)
    const result = await withClient(
      tools,
      { allowOrigin: [], allowWrite: [], allowWasm: [file], only: [name] },
      (client) => call(client, name, { inventory: '65', held: '12' }),
    )
    if (result.result !== '53') throw new Error('Unexpected inventory result')
    return { name, exportName, parameters, candidates, training, heldOut, authorization, result }
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await wasmDemo(), null, 2))
