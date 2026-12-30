import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { pathToFileURL } from 'node:url'
import { buildSchema, execute, parse, print, validate } from 'graphql'

export const sdl = await readFile(new URL('./timetable.graphql', import.meta.url), 'utf8')
const schema = buildSchema(sdl)
const trips = [
  {
    code: 'T1',
    title: '潮汐小径',
    region: 'COAST',
    start: { station: '海港', platform: 3 },
    rating: 4.75,
    available: true,
  },
  {
    code: 'T2',
    title: '灯塔慢车',
    region: 'COAST',
    start: { station: '白沙', platform: 2 },
    rating: 4.35,
    available: false,
  },
  {
    code: 'T3',
    title: '丘陵环线',
    region: 'HILLS',
    start: { station: '竹林', platform: 5 },
    rating: 4.2,
    available: true,
  },
]
const rootValue = {
  trip: ({ code }) => trips.find((t) => t.code === code),
  departures: ({ filter: { region, criteria } }) =>
    trips
      .filter(
        (t) =>
          t.region === region &&
          t.rating >= criteria.minRating &&
          (criteria.includeFull || t.available),
      )
      .slice(0, Math.max(0, criteria.limit)),
  directions: ({ station }) => {
    const trip = trips.find((t) => t.start.station === station)
    return trip ? station + ' · ' + trip.start.platform + ' 号站台' : '暂无站台信息'
  },
  routes: () => trips.map((t) => t.title),
}

// Independent fixed documents for this fixture. Never parse or execute a
// caller's query text. Only the approved document's variables cross the wire.
const fields = '{code title region start {station platform} rating available}'
const approved = new Map(
  [
    'query Any2MCPRead($code: ID!) {trip(code: $code) ' + fields + '}',
    'query Any2MCPRead($filter: Filter!) {departures(filter: $filter) ' + fields + '}',
    'query Any2MCPRead($station: String!) {directions(station: $station)}',
    'query Any2MCPRead {routes}',
  ].map((text) => {
    const document = parse(text)
    if (validate(schema, document).length) throw new Error('Inconsistent timetable example')
    return [print(document), document]
  }),
)

export async function timetable() {
  const requests = []
  const server = createServer(async (req, res) => {
    if (
      req.method !== 'POST' ||
      req.url !== '/graphql' ||
      req.headers.authorization ||
      req.headers.cookie ||
      req.headers['content-type'] !== 'application/json'
    )
      return res.writeHead(404).end()
    try {
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        if ((size += chunk.length) > 128 * 1024) throw new Error()
        chunks.push(chunk)
      }
      const { operationName, query, variables } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      const document = approved.get(query)
      if (!document || operationName !== 'Any2MCPRead') throw new Error()
      if (requests.length === 32) requests.shift()
      requests.push({ operationName, query, variables })
      const result = await execute({
        schema,
        document,
        rootValue,
        operationName,
        variableValues: variables,
      })
      res
        .writeHead(200, { 'Content-Type': 'application/graphql-response+json; charset=utf-8' })
        .end(JSON.stringify(result))
    } catch {
      res.writeHead(400).end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  return {
    origin,
    url: origin + '/graphql',
    requests,
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = await timetable()
  console.log('Local timetable ready. In a second terminal, set this variable.')
  console.log('base=' + app.origin)
  console.log('Use Ctrl+C to stop the local service.')
}
