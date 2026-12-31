// Start the two fixed local sample endpoints just for the lifetime of
// the reviewed batch. No server, command or arguments come from a report.
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { store } from './store.mjs'
const [root, port, pin, installation] = process.argv.slice(2)
if (
  !isAbsolute(root) ||
  !/^\d{4,5}$/.test(port) ||
  +port < 1024 ||
  +port > 65535 ||
  !/^[a-f0-9]{64}$/.test(pin) ||
  (installation && !isAbsolute(installation))
)
  throw new Error('QUOTES_CONFIG')
const { serveBatch } = installation
  ? await import(
      pathToFileURL(join(installation, 'node_modules/any2mcp/dist/generate/gateway.js')).href
    )
  : await import('../../dist/generate/gateway.js')
const app = await store(Number(port))
try {
  if (app.origin !== 'http://127.0.0.1:' + port) throw new Error('QUOTES_ORIGIN')
  for (const event of ['SIGTERM', 'SIGINT']) process.once(event, app.close)
  process.stdin.once('end', app.close)
  await serveBatch(
    join(root, 'bundle'),
    ['sheet_view', 'api_view', 'page_view'],
    {
      allowOrigin: [app.origin],
      allowWrite: [],
      allowDataset: [join(root, 'prices.ods')],
      allowWasm: [join(root, 'math.wasm')],
      only: ['sheet_price', 'api_price', 'page_price', 'difference'],
      pin,
    },
    false,
    'price_gap',
  )
} catch (e) {
  app.close()
  throw e
}
