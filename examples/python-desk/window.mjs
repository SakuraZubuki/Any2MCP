import { Command } from 'commander'
import { join } from 'node:path'
import { withDesk } from '../labels/desk.mjs'
import { session } from './session.mjs'

const opts = new Command()
  .requiredOption('--out <directory>', 'Create a private directory for the result')
  .option('--installed', 'Use a trusted local installation')
  .option('--module <file.py>', 'Preview one trusted, reviewed local Python module')
  .option('--check', 'Check the pinned synthetic example only, headlessly')
  .parse()
  .opts()

try {
  const app = await session(opts)
  console.log('输出目录', app.root)
  const checks = opts.check ? await import('./check.mjs') : null
  await withDesk(app, checks?.during(app), new URL('index.html', import.meta.url))
  if (checks) await checks.after(app)
  if (app.published) console.log('MCP 配置', join(app.root, 'bundle/mcp.json'))
} catch (e) {
  if (e.code === 'EEXIST') console.error('目录已存在，请另选新目录。')
  else if (e.message.startsWith('PY_DESK_')) console.error(e.message)
  else if (opts.check) throw e
  else console.error('无法启动。请核对 Chrome、Python、程序文件及输出位置。')
  process.exitCode = 1
}
