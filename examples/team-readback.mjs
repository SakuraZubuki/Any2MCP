import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { call, withClient } from '../dist/client.js'
import { saveTool } from '../dist/capability.js'
import { fromOpenAPI } from '../dist/openapi.js'
import { teamRuntime } from '../dist/team/index.js'
import { document } from './demo.mjs'
import { lab } from './lab.mjs'
import { sessionLab } from './readback/demo.mjs'

const team = fileURLToPath(new URL('./teams/verified-session.json', import.meta.url))

export async function sessionTeam() {
  const sessions = await sessionLab()
  const editorial = await lab().catch(async (error) => {
    await sessions.cleanup()
    throw error
  })
  const cleanup = async () => {
    editorial.close()
    await sessions.cleanup()
  }
  try {
    for (const tool of fromOpenAPI(document, editorial.titles)) await saveTool(sessions.dir, tool)
    const { readback, ...base } = sessions.policy
    const policy = { ...base, allowOrigin: [...base.allowOrigin, editorial.titles], team }
    return { ...sessions, editorial, policy, cleanup }
  } catch (error) {
    await cleanup()
    throw error
  }
}

export async function demo() {
  const { dir, app, state, policy, cleanup } = await sessionTeam()
  try {
    const before = app.state.posts
    const { server, stop, review, pin } = await teamRuntime(dir, policy, policy.team)
    await server.close().finally(stop)
    assert.equal(state.reads, 0)
    const input = {
      topic: 'Ocean currents',
      speaker: 'Lin',
      track: 'research',
      requestId: randomUUID(),
    }
    const invoke = () =>
      withClient(dir, { ...policy, pin }, (client) => call(client, review.tool, input))
    const first = await invoke()
    const again = await invoke()
    assert.deepEqual(first, { status: 'verified', confirmation: 'received' })
    assert.deepEqual(again, { status: 'already_present', confirmation: 'not_called' })
    assert.deepEqual((await app.read()).at(-1), {
      title: 'Reading · Ocean currents',
      owner: 'Lin',
      track: 'research',
    })
    assert.equal(app.state.posts - before, 1)
    assert.equal(state.reads, 3)
    return {
      roles: review.roles.map(({ role, tools, receives }) => ({ role, tools, receives })),
      first,
      again,
      observations: state.reads,
      submissions: app.state.posts - before,
    }
  } finally {
    await cleanup()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await demo(), null, 2))
