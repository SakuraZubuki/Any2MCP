import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { saveTool } from '../../dist/capability.js'
import { call, withClient } from '../../dist/client.js'
import { fromOpenAPI } from '../../dist/openapi.js'
import { planner } from '../planner.mjs'
import { learnPlanner } from '../showcase.mjs'

const document = JSON.parse(
  await readFile(new URL('./observer.openapi.json', import.meta.url), 'utf8'),
)
const contract = fileURLToPath(new URL('./ensure-session.json', import.meta.url))

// A second service reads the persisted collection. It never sees the action's
// confirmation, presenter input or journal ID. Reject non-unique identities.
export async function sessionLab() {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-readback-'))
  const dir = join(root, 'tools')
  const app = await planner()
  const state = { reads: 0, intercept: (row) => row }
  const lookup = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'no-store')
    try {
      const url = new URL(req.url, 'http://127.0.0.1')
      const title = url.searchParams.get('session')
      if (
        req.method !== 'GET' ||
        url.pathname !== '/lookup' ||
        !title ||
        url.searchParams.size !== 1
      )
        throw new Error()
      state.reads++
      const found = (await app.read()).filter((row) => row.title === title)
      if (found.length > 1) throw new Error()
      const row = found.length
        ? {
            state: 'found',
            title: found[0].title,
            presenter: found[0].owner,
            track: found[0].track,
          }
        : { state: 'missing', title, presenter: '', track: '' }
      res.end(JSON.stringify(await state.intercept(row)))
    } catch {
      res.statusCode = 503
      res.end('{}')
    }
  })
  const cleanup = async () => {
    lookup.close()
    lookup.closeAllConnections()
    app.close()
    await rm(root, { recursive: true, force: true })
  }
  try {
    lookup.listen(0, '127.0.0.1')
    await once(lookup, 'listening')
    const origin = 'http://127.0.0.1:' + lookup.address().port
    await learnPlanner(app, dir)
    for (const tool of fromOpenAPI(document, origin)) await saveTool(dir, tool)
    const policy = {
      allowOrigin: [app.url, origin],
      allowWrite: ['schedule'],
      writeJournal: join(root, 'journal'),
      readback: [contract],
    }
    return { root, dir, app, policy, state, cleanup }
  } catch (error) {
    await cleanup()
    throw error
  }
}

export async function demo() {
  const { dir, app, policy, state, cleanup } = await sessionLab()
  try {
    const before = app.state.posts
    const input = {
      title: 'Readback design',
      owner: 'Lin',
      track: 'systems',
      requestId: randomUUID(),
    }
    const invoke = () => withClient(dir, policy, (client) => call(client, 'ensure_session', input))
    const first = await invoke()
    const again = await invoke()
    assert.deepEqual(first, { status: 'verified', confirmation: 'received' })
    assert.deepEqual(again, { status: 'already_present', confirmation: 'not_called' })
    assert.equal(app.state.posts - before, 1)
    assert.equal(state.reads, 3)
    return { first, again, observations: state.reads, submissions: app.state.posts - before }
  } finally {
    await cleanup()
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await demo(), null, 2))
