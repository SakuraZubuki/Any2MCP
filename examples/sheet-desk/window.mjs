import { Command } from 'commander'
import { join } from 'node:path'
import { withDesk } from '../labels/desk.mjs'
import { session } from './session.mjs'

const options = new Command()
  .requiredOption('--out <directory>', 'Create a private directory for the result')
  .option('--installed', 'Use a trusted local installation')
  .option('--workbook <file.xlsx>', 'Inspect one approved local single-sheet workbook')
  .option('--examples <file.json>', 'Pre-fill the table from reviewed, non-sensitive examples')
  .option('--check', 'Use the synthetic template only, headlessly')
  .parse()
  .opts()

try {
  const app = await session(options)
  console.log('输出目录', app.root)
  const checks = options.check ? await import('./check.mjs') : null
  await withDesk(app, checks?.during(app), new URL('index.html', import.meta.url))
  if (checks) await checks.after(app)
  if (app.published) console.log('MCP 配置', join(app.root, 'bundle/mcp.json'))
} catch (e) {
  if (e.code === 'EEXIST') console.error('目录已存在，请另选新目录。')
  else if (e.message.startsWith('SHEET_DESK_')) console.error(e.message)
  else if (options.check) throw e
  else console.error('未能启动。请核对本机安装、浏览器和工作簿格式。')
  process.exitCode = 1
}
