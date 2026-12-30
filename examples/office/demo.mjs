import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { discoverOffice } from '../../dist/office/index.js'
import { fromLocalTool, saveTool } from '../../dist/capability.js'
import { call, withClient } from '../../dist/client.js'

export async function officeDemo() {
  const { tools, report } = await discoverOffice()
  if (!tools.length) return { report }
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-office-demo-'))
  try {
    for (const tool of tools) await saveTool(dir, fromLocalTool(tool))
    const policy = {
      allowOrigin: [],
      allowWrite: [],
      allowOffice: true,
      only: tools.map((t) => t.name),
    }
    return await withClient(dir, policy, async (client) => {
      const results = {}
      for (const tool of tools) {
        const text = tool.contract.operation.startsWith('tsv_')
          ? '订货编号\t物料\t件数\n0012\tCotton, blue\t32\n0013\tPaper & ink\t18'
          : '三月盘点\n到货 50 件\n来自 Paper & Ink'
        results[tool.name] = await call(client, tool.name, { text })
      }
      return { report, results }
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await officeDemo()
  console.log(JSON.stringify(result, null, 2))
  if (!result.results) process.exitCode = 1
}
