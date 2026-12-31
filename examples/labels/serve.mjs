import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { startStore } from './store.mjs'
const [root, port, pin, name, mode, installation] = process.argv.slice(2)
if (
  !isAbsolute(root) ||
  !/^\d{4,5}$/.test(port) ||
  Number(port) < 1024 ||
  Number(port) > 65535 ||
  !/^[a-f0-9]{64}$/.test(pin) ||
  !/^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(name) ||
  !['lookup', 'vim'].includes(mode) ||
  (installation && !isAbsolute(installation))
)
  throw new Error('LABELS_CONFIG')
const { serveBatch } = installation
  ? await import(
      pathToFileURL(join(installation, 'node_modules/any2mcp/dist/generate/gateway.js')).href
    )
  : await import('../../dist/generate/gateway.js')
const app = await startStore(Number(port))
try {
  if (app.origin !== 'http://127.0.0.1:' + port) throw new Error('LABELS_ORIGIN')
  for (const event of ['SIGINT', 'SIGTERM']) process.once(event, app.close)
  process.stdin.once('end', app.close)
  await serveBatch(
    join(root, 'bundle'),
    ['route_1', 'route_2', 'route_3'],
    {
      pin,
      allowOrigin: [app.origin],
      allowWrite: [],
      allowDataset: [join(root, 'stock.csv')],
      allowVim: mode === 'vim',
      only: [
        'step_1_dataset',
        'step_1_table',
        'step_1_spec',
        ...(mode === 'vim' ? ['step_2_vim'] : []),
      ],
    },
    false,
    name,
  )
} catch (error) {
  app.close()
  throw error
}
