import { Command } from 'commander'
import { mkdir, mkdtemp, readFile, rm, lstat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { learnKit } from '../../dist/kit.js'
import { loadTools } from '../../dist/capability.js'
import { isWrite } from '../../dist/catalog.js'
import { transportOptions, withClient } from '../../dist/client.js'
import { restrict } from '../../dist/team/contract.js'
import { publish } from '../../dist/publish.js'
import { VERSION } from '../../dist/version.js'

const read = (name) => readFile(new URL(name, import.meta.url), 'utf8')
const labels = JSON.parse(await read('./labels.json'))
const opts = new Command()
  .description(
    'Check installed read-only operations and export one independently pinned MCP configuration per operation.',
  )
  .requiredOption('--out <directory>', 'new private local catalog')
  .option('--with-office', 'also verify LibreOffice with temporary profiles')
  .parse()
  .opts()
const target = resolve(opts.out)
const parent = dirname(target)
const exists = await lstat(target).catch((e) => {
  if (e.code !== 'ENOENT') throw e
})
if (exists) throw new Error('OUTPUT_EXISTS: choose a new directory.')
await mkdir(parent, { recursive: true, mode: 0o700 })
const stage = await mkdtemp(join(parent, '.any2mcp-profiles-'))
const data = (name, value) =>
  writeFile(join(stage, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
let published = false
try {
  const tools = join(stage, 'tools')
  const kit = await learnKit(tools, opts.withOffice)
  const manifests = await loadTools(tools)
  const records = []
  await mkdir(join(stage, 'profiles'), { mode: 0o700 })
  for (const tool of manifests) {
    if (isWrite(tool) || !['office', 'pack', 'pandoc', 'help'].includes(tool.contract.provider))
      throw new Error('PROFILE_UNSUPPORTED_SOURCE')
    const policy = restrict([tool], { allowOrigin: [], allowWrite: [] }, new Map(), new Map())
    const schema = await withClient(tools, policy, async (client) => {
      const page = await client.listTools()
      const item = page.tools[0]
      if (
        page.nextCursor !== undefined ||
        page.tools.length !== 1 ||
        item?.name !== tool.name ||
        item.annotations?.readOnlyHint !== true ||
        item.annotations.destructiveHint !== false ||
        item._meta?.['any2mcp.dev/fingerprint'] !== tool.evidence.fingerprint
      )
        throw new Error('PROFILE_SCOPE_CHANGED')
      return item
    })
    const file = 'profiles/' + tool.name + '.json'
    // Use the final absolute path. No staging path or example value enters a profile.
    const config = transportOptions(join(target, 'tools'), policy)
    await data(file, { mcpServers: { ['a2m_' + tool.name]: config } })
    records.push({
      name: tool.name,
      label: labels[tool.name] ?? schema.description ?? tool.name,
      origin: tool.origin,
      provider: tool.contract.provider,
      evidence: tool.evidence.source,
      inputs: tool.contract.inputs,
      outputs: tool.contract.outputs,
      pin: policy.pin,
      file,
    })
  }
  if (!records.length || records.length !== kit.total) throw new Error('PROFILE_COUNT')
  const index = { version: VERSION, total: kit.total, providers: kit.providers, records }
  await data('index.json', index)
  const html = (await read('./index.html')).replace('@@CATALOG@@', () =>
    JSON.stringify(index).replaceAll('<', '\\u003c'),
  )
  await writeFile(join(stage, 'index.html'), html, { flag: 'wx', mode: 0o600 })
  await publish(stage, target)
  published = true
  console.log(
    JSON.stringify(
      {
        verified: kit.total,
        providers: kit.providers,
        index: join(target, 'index.html'),
        clientSettingsChanged: false,
      },
      null,
      2,
    ),
  )
} finally {
  if (!published) await rm(stage, { force: true, recursive: true })
}
