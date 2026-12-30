import { lstat, mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { loadTools } from './capability.js'
import { catalog, isWrite, type Policy } from './catalog.js'
import { transportOptions, withClient } from './client.js'
import { save } from './generate/deploy.js'
import { maxCandidates } from './generate/project.js'
import { requireReadOnly } from './generate/sources.js'
import { resolveGrants } from './grants.js'
import { publish } from './publish.js'
import { checkPin, catalogPin } from './team/contract.js'
import { VERSION } from './version.js'

// Each server configuration contains only the grant for its verified tool.
// The inventory is data. No CLI argument or command is taken from its metadata.
export async function exportProfiles(directory: string, out: string, policy: Policy) {
  requireReadOnly({ ...policy, pin: undefined }, false)
  const source = await realpath(directory)
  const target = resolve(out)
  const existing = await lstat(target).catch((e) => {
    if (e.code !== 'ENOENT') throw e
    return null
  })
  if (existing) throw new Error('PROFILE_DESTINATION_EXISTS')
  const approved = await resolveGrants(policy)
  const tools = approved.authorize(await loadTools(source))
  if (
    !tools.length ||
    tools.length > maxCandidates ||
    tools.some(isWrite) ||
    new Set(tools.map((t) => t.name.toLowerCase())).size !== tools.length
  )
    throw new Error('PROFILE_SCOPE')
  const pin = catalogPin(tools)
  checkPin(policy.pin, pin)
  const parent = dirname(target)
  await mkdir(parent, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(join(parent, '.any2mcp-profiles-'))
  try {
    const records = []
    async function check(tool: (typeof tools)[number]) {
      const subset = approved.scope([tool])
      const options = transportOptions(source, subset)
      const label = await withClient(source, subset, async (client) => {
        const { tools: entries, nextCursor } = await client.listTools()
        const entry = entries[0]
        if (
          nextCursor !== undefined ||
          entries.length !== 1 ||
          entry?.name !== tool.name ||
          entry.annotations?.readOnlyHint !== true ||
          entry.annotations.destructiveHint !== false ||
          entry._meta?.['any2mcp.dev/fingerprint'] !== tool.evidence.fingerprint
        )
          throw new Error('PROFILE_CHANGED')
        return entry.description ?? tool.name
      })
      const file = 'a2m_' + tool.name + '.json'
      await save(join(stage, file), { mcpServers: { ['a2m_' + tool.name]: options } })
      return {
        name: tool.name,
        label,
        file,
        pin: subset.pin,
        provider: tool.contract.provider,
        origin: tool.origin,
        inputs: tool.contract.inputs,
        outputs: 'outputs' in tool.contract ? tool.contract.outputs : [],
        evidence: tool.evidence.source,
      }
    }
    // Bound simultaneous local processes. On any failure drain the page
    // before removing the staging folder so no client can publish late.
    for (let i = 0; i < tools.length; i += 3) {
      const page = await Promise.allSettled(tools.slice(i, i + 3).map(check))
      for (const item of page) {
        if (item.status === 'rejected') throw item.reason
        records.push(item.value)
      }
    }
    const current = await resolveGrants(policy)
    checkPin(pin, catalogPin(current.authorize(await loadTools(source))))
    const summary = {
      version: VERSION,
      pin,
      total: records.length,
      providers: catalog(tools).providers,
    }
    await save(join(stage, 'index.json'), { ...summary, records })
    await publish(stage, target)
    return { ...summary, directory: target }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
