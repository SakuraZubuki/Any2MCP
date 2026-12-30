import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { call, withClient } from '../../dist/client.js'

const artifact = (path) => fileURLToPath(new URL(path, import.meta.url))

// Running this demo compiles and operates only the two bundled AppKit examples.
export async function nativeDemo() {
  const tools = await mkdtemp(join(tmpdir(), 'any2mcp-native-demo-'))
  try {
    const panels = [
      {
        name: 'upper_heading',
        source: artifact('LetterDesk.swift'),
        examples: artifact('letters.json'),
        input: { heading: 'April days' },
      },
      {
        name: 'available_units',
        source: artifact('StockDesk.swift'),
        examples: artifact('stock.json'),
        input: { inventory: '65', held: '12' },
      },
    ]
    const learned = []
    for (const { name, source, examples } of panels) {
      const { stdout } = await promisify(execFile)(process.execPath, [
        artifact('../../dist/cli.js'),
        'learn-native',
        source,
        '--name',
        name,
        '--examples',
        examples,
        '--confirm-native',
        '--tools',
        tools,
      ])
      const { candidates, training, heldOut } = JSON.parse(stdout)
      learned.push({ name, candidates, training, heldOut })
    }
    const policy = {
      allowOrigin: [],
      allowWrite: [],
      allowNative: panels.map((p) => p.source),
      only: panels.map((p) => p.name),
    }
    return await withClient(tools, policy, async (client) => {
      const results = {}
      for (const panel of panels) results[panel.name] = await call(client, panel.name, panel.input)
      return { learned, results }
    })
  } finally {
    await rm(tools, { force: true, recursive: true })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await nativeDemo(), null, 2))
