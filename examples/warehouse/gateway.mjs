// This launcher is specific to the synthetic training fixture. It restarts
// that one page for the lifetime of a single stdio client. It never reads
// a saved command, an executable from a manifest, or a remote address.
import { join, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fixture } from '../show-select/app.mjs'

const [root, port, pin, installation] = process.argv.slice(2)
if (
  !isAbsolute(root) ||
  !/^\d{4,5}$/.test(port) ||
  +port < 1024 ||
  +port > 65535 ||
  !/^[a-f0-9]{64}$/.test(pin) ||
  (installation && !isAbsolute(installation))
)
  throw new Error('WAREHOUSE_CONFIG')
const { serve } = installation
  ? await import(pathToFileURL(join(installation, 'node_modules/any2mcp/dist/server.js')).href)
  : await import('../../dist/server.js')
const app = await fixture(Number(port))
try {
  if (app.origin !== 'http://127.0.0.1:' + port) throw new Error('WAREHOUSE_ORIGIN')
  for (const event of ['SIGTERM', 'SIGINT']) process.once(event, app.close)
  process.stdin.once('end', app.close)
  await serve(join(root, 'shipment/tools'), {
    allowOrigin: [app.origin],
    allowWrite: [],
    allowUnits: true,
    allowCalc: true,
    allowDataset: [join(root, 'parcels.xlsx')],
    only: ['packages', 'calc_subtract', 'units_kg_to_gram', 'region_quote'],
    team: join(root, 'shipment/shipment.json'),
    pin,
  })
} catch (e) {
  app.close()
  throw e
}
