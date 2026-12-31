import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { venue } from './venue.mjs'
const [root, port, pin, installation] = process.argv.slice(2)
if (
  !isAbsolute(root) ||
  !/^\d{4,5}$/.test(port) ||
  Number(port) < 1024 ||
  Number(port) > 65535 ||
  !/^[a-f0-9]{64}$/.test(pin) ||
  (installation && !isAbsolute(installation))
)
  throw new Error('ROUTE_CONFIG')
const { serve } = installation
  ? await import(pathToFileURL(join(installation, 'node_modules/any2mcp/dist/server.js')).href)
  : await import('../../dist/server.js')
const app = await venue(Number(port))
try {
  if (app.origin !== 'http://127.0.0.1:' + port) throw new Error('ROUTE_ORIGIN')
  for (const event of ['SIGINT', 'SIGTERM']) process.once(event, app.close)
  process.stdin.once('end', app.close)
  await serve(join(root, 'bundle', 'tools'), {
    pin,
    team: join(root, 'bundle', 'locate_hall.json'),
    allowWrite: [],
    allowOrigin: [app.origin],
    allowIcu: true,
    allowDataset: [join(root, 'tickets.csv')],
    only: ['link_1', 'icu_upper', 'link_3', 'link_4'],
  })
} catch (error) {
  app.close()
  throw error
}
