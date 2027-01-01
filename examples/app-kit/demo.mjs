// Run only inside the disposable image. The owner reviews the CLI recipe,
// while the developer's agent sees examples and a declarative plan over MCP.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { withMedia } from './media.mjs'
import { withLibrary } from './library.mjs'

const cli = async (...args) =>
  JSON.parse(
    (
      await promisify(execFile)(process.execPath, ['dist/cli.js', 'app-kit', ...args], {
        timeout: 90000,
      })
    ).stdout,
  )
const load = async (file) => JSON.parse(await readFile(file, 'utf8'))
async function connect(file, name, run) {
  const c = new Client({ name: 'app-kit-replay', version: '1' })
  try {
    await c.connect(new StdioClientTransport((await load(file)).mcpServers[name]))
    const { tools } = await c.listTools()
    return await run(async (name, args = {}) => {
      const response = await c.callTool({ name, arguments: args })
      assert.ok(!response.isError, JSON.stringify(response.content))
      return response.structuredContent
    }, tools)
  } finally {
    await c.close()
  }
}

async function exercise({ recipe, inputs, list }, name, aliases) {
  const folder = await mkdtemp('/tmp/app-kit-')
  const root = join(folder, 'workspace')
  const rows = () => list(join(root, 'state'))
  const project = (data) =>
    Object.fromEntries(Object.entries(aliases).map(([key, alias]) => [alias, data[key]]))
  try {
    const { executable, ...draft } = recipe
    const work = await cli('inspect', executable, '--out', join(folder, 'draft'))
    const { file } = await connect(work.author, 'author', async (call, tools) => {
      assert.deepEqual(
        tools.map((t) => t.name),
        ['a2m_catalog', 'a2m_draft'],
      )
      assert.equal((await call('a2m_catalog')).executable, executable)
      return call('a2m_draft', draft)
    })
    const command = ['record', file, '--out', root]
    const preview = await cli(...command)
    assert.deepEqual(preview.recipe, recipe)
    assert.equal(preview.executed, false)
    assert.deepEqual(await readdir(folder), ['draft'])
    const recorded = await cli(...command, '--approve', preview.approval, '--confirm-trials')
    assert.deepEqual(await rows(), inputs.slice(0, 3))
    assert.ok(!(await readdir(root)).includes('adapter.mjs'))
    const { config } = await connect(recorded.author, 'author', async (call) => {
      const { catalog, recording } = await call('a2m_catalog')
      assert.equal(recording.trace, recorded.evidence.trace)
      const inputs = catalog.actions[0].demos.map(({ args }) => project(args))
      const lesson = { tools: [{ name, inputs }] }
      const plan = await call('a2m_plan', lesson)
      assert.deepEqual(plan.plans[0].bindings, aliases)
      const published = await call('a2m_publish', lesson)
      assert.equal(published.pin, plan.pin)
      return published
    })
    const requests = inputs
      .slice(3)
      .map((r, i) => ({ ...project(r), requestId: 'appkit-request-00' + i }))
    await connect(config, 'app', async (call, tools) => {
      assert.deepEqual(
        tools.map((t) => t.name),
        [name],
      )
      for (const [i, request] of requests.entries()) {
        const p = await call(name, request)
        assert.equal(p.status, 'approval_required')
        assert.deepEqual(await rows(), inputs.slice(0, i + 3))
        const grant = await cli('review', root, p.request)
        assert.deepEqual(grant.args, inputs[i + 3])
        assert.deepEqual(grant.read, recipe.read)
        assert.equal(grant.action, recipe.action.id)
        await cli('review', root, p.request, '--confirm-write')
        assert.equal((await call(name, request)).status, 'verified')
        assert.deepEqual(await rows(), inputs.slice(0, i + 4))
      }
    })
    await connect(config, 'app', async (call) => {
      assert.equal((await call(name, requests[0])).status, 'prior_confirmation')
      const again = { ...requests[1], requestId: 'appkit-repeat-000' }
      const duplicate = await call(name, again)
      await cli('review', root, duplicate.request, '--confirm-write')
      assert.equal((await call(name, again)).status, 'already_present')
    })
    assert.deepEqual(await rows(), inputs)
    console.log(
      JSON.stringify({
        app: recipe.app,
        revision: recipe.revision,
        name,
        aliases,
        mapping: recorded.evidence.mapping,
        verified: inputs.slice(3),
        count: inputs.length,
      }),
    )
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

await withMedia(async ({ recipe, songs, list }) =>
  exercise(
    {
      recipe,
      inputs: songs.map((song) => ({ song })),
      list: async () => (await list()).map((song) => ({ song })),
    },
    'queue_sample',
    { song: 'track' },
  ),
)
await withLibrary((opts) => exercise(opts, 'catalog_entry', { title: 'book', author: 'writer' }))
