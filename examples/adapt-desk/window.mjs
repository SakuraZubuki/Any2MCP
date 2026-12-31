import { Command } from 'commander'
import { join } from 'node:path'
import { withDesk } from '../labels/desk.mjs'
import { session } from './session.mjs'

const options = new Command()
  .requiredOption('--out <directory>', 'Create a new private output directory')
  .option('--installed', 'Use the trusted installation from the current directory')
  .option(
    '--file <path>',
    'Use a reviewed read-only dataset (repeat up to 4 times)',
    (v, a) => [...a, v],
    [],
  )
  .option('--check', 'Run offline headless checks using synthetic data only')
  .parse()
  .opts()
try {
  const app = await session(options)
  console.log('输出目录', app.root)
  const checks = options.check ? await import('./check.mjs') : null
  await withDesk(app, checks?.during(app), new URL('index.html', import.meta.url))
  if (checks) await checks.after(app)
  for (const item of app.saved.values())
    console.log(item.format.toUpperCase(), 'MCP 配置', join(app.root, item.bundle, 'mcp.json'))
} catch (e) {
  if (e.code === 'EEXIST') console.error('该目录已存在。请指定全新的输出目录。')
  else if (e.message === 'DESK_OPTIONS')
    console.error('请指定至多 4 个不同的本机单表文件。自动验收仅使用内置合成数据。')
  else if (options.check) throw e
  else console.error('未能启动。请核对本机编译产物、浏览器及文件类型。')
  process.exitCode = 1
}
