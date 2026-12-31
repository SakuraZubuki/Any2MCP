// Dedicated to the synthetic dispatch fixture. Never run a saved command,
// import a supplied site, or derive grants from an edited report.
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { arithmetic, name, openSites } from './fixtures.mjs'

const args = process.argv.slice(2)
const [root, stock, sales, pin, slot, installation] = args
const port = (s) => /^[1-9]\d{3,4}$/.test(s) && Number(s) >= 1024 && Number(s) <= 65535
if (
  ![5, 6].includes(args.length) ||
  !isAbsolute(root) ||
  !port(stock) ||
  !port(sales) ||
  stock === sales ||
  !/^[a-f0-9]{64}$/.test(pin) ||
  !/^[1-4]$/.test(slot) ||
  (installation !== undefined && !isAbsolute(installation))
)
  throw new Error('DISPATCH_CONFIG')
const { serve } = installation
  ? await import(pathToFileURL(join(installation, 'node_modules/any2mcp/dist/server.js')).href)
  : await import('../../dist/server.js')
const sites = await openSites(Number(stock), Number(sales))
try {
  if (sites.stock !== 'http://127.0.0.1:' + stock || sites.sales !== 'http://127.0.0.1:' + sales)
    throw new Error('DISPATCH_ORIGIN')
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, sites.close)
  process.stdin.once('end', sites.close)
  await serve(join(root, 'bundle', 'tools'), {
    team: join(root, 'bundle', name + '.json'),
    pin,
    allowWrite: [],
    allowOrigin: [sites.stock, sites.sales],
    allowDataset: [join(root, 'docks.csv')],
    allowWasm: [join(root, 'delta.wasm')],
    only: [1, 2, 3, 4].map((i) => (i === Number(slot) ? arithmetic : 'link_' + i)),
  })
} catch (error) {
  await sites.close()
  throw error
}
