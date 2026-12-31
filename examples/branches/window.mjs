import { Command } from 'commander'
import { join } from 'node:path'
import { withDesk } from '../labels/desk.mjs'
import { session } from './session.mjs'

const opts = new Command()
  .requiredOption('--out <directory>', 'New output directory')
  .option('--installed', 'Use the trusted local installation in this directory')
  .option('--check', 'Check the synthetic demonstration headlessly')
  .option(
    '--file <snapshot>',
    'Approve a dataset in interactive mode (repeat 2–4 times)',
    (file, all) => [...all, file],
    [],
  )
  .parse()
  .opts()
const app = await session(opts)
console.log('输出目录', app.root)
const checks = opts.check ? await import('./check.mjs') : null
await withDesk(app, checks?.during(app), new URL('index.html', import.meta.url))
if (checks) await checks.after(app)
if (app.published) console.log('MCP 配置', join(app.root, 'bundle', 'mcp.json'))
