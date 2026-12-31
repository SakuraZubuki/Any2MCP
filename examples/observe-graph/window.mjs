import { Command } from 'commander'
import { join } from 'node:path'
import { withDesk } from '../labels/desk.mjs'
import { session } from './session.mjs'
const opts = new Command()
  .requiredOption('--out <directory>', 'New private output directory')
  .option('--installed', 'Use a trusted local installation')
  .option('--check', 'Run the synthetic example headlessly')
  .parse()
  .opts()
const app = await session(opts)
console.log('输出目录', app.root)
const checks = opts.check ? await import('./check.mjs') : null
await withDesk(app, checks?.during(app), new URL('index.html', import.meta.url))
if (checks) await checks.after(app)
if (app.published) console.log('MCP 配置', join(app.root, 'bundle/mcp.json'))
