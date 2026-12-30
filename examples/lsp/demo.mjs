import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { call, withClient } from '../../dist/client.js'

export async function lspDemo() {
  const tools = await mkdtemp(join(tmpdir(), 'any2mcp-lsp-demo-'))
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [
      fileURLToPath(new URL('../../dist/cli.js', import.meta.url)),
      'discover-lsp',
      '--confirm-lsp',
      '--tools',
      tools,
    ])
    const { report, files } = JSON.parse(stdout)
    const examples = [
      ['lsp_json_format', '{"title":"货架 📦","available":8}'],
      ['lsp_css_symbols', '.inStock{color:green;}\n.sold{color:gray;}'],
      ['lsp_html_folds', '<article>\n<h2>List</h2>\n<p>Chair</p>\n</article>'],
    ]
    const allowLsp = report.filter((row) => row.verified?.length).map((row) => row.language)
    const enabled = examples.filter(([name]) =>
      report.some((row) => row.verified?.some((op) => 'lsp_' + row.language + '_' + op === name)),
    )
    if (!enabled.length) throw new Error('LSP_UNAVAILABLE')
    return await withClient(
      tools,
      { allowLsp, allowOrigin: [], allowWrite: [], only: enabled.map(([name]) => name) },
      async (client) => {
        const results = {}
        for (const [name, text] of enabled) {
          const value = await call(client, name, { text })
          results[name] = value.text ?? JSON.parse(value.result)
        }
        return { discovered: files.length, results }
      },
    )
  } finally {
    await rm(tools, { recursive: true, force: true })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await lspDemo(), null, 2))
