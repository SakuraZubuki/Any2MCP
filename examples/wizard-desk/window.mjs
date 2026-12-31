import { Command } from 'commander'
import { join } from 'node:path'
import { withDesk } from '../labels/desk.mjs'
import { session } from './session.mjs'

const opts = new Command()
  .requiredOption('--out <directory>', 'Create a private directory for the result')
  .option('--installed', 'Use a trusted local installation')
  .option('--url <url>', 'Use one authorized local calculator instead of the example')
  .option('--check', 'Check the bundled synthetic calculator headlessly')
  .parse()
  .opts()

let app
try {
  app = await session(opts)
  console.log('输出目录', app.root)
  const checks = opts.check ? await import('./check.mjs') : null
  await withDesk(app, checks?.during(app), new URL('index.html', import.meta.url))
  await app.site?.close()
  if (checks) await checks.after(app)
  if (app.published) {
    if (app.site) console.log('在源码目录重新启动示例站', app.info.restart)
    console.log('MCP 配置', join(app.root, 'bundle/mcp.json'))
  }
} catch (e) {
  if (e.code === 'EEXIST') console.error('目录已存在，请另选新目录。')
  else if (e.message.startsWith('WIZARD_DESK_')) console.error(e.message)
  else if (opts.check) throw e
  else console.error('启动失败，请检查浏览器、本机应用及输出目录。')
  process.exitCode = 1
} finally {
  await app?.site?.close()
}
