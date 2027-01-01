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
import { withTasks } from './tasks.mjs'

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

async function renameBooks(config, root, { lookup, edit }, records, renames) {
  const expected = await records()
  const requests = []
  await connect(config, 'app', async (call) => {
    for (const [i, value] of renames.entries()) {
      const book = expected[edit.examples.length + i]
      const { items, total } = await call(lookup.name, { where: { title: book.fields.title } })
      assert.equal(total, 1)
      assert.equal(items.length, 1)
      const { recordId, fields, revision } = items[0]
      assert.deepEqual({ recordId, fields }, book)
      assert.match(revision, /^[a-f0-9]{64}$/)
      const request = { recordId, revision, value, requestId: 'appkit-rename-00' + i }
      const preview = await call(edit.name, request)
      assert.equal(preview.status, 'approval_required')
      assert.deepEqual(await records(), expected)
      const grant = await cli('review', root, preview.request)
      assert.deepEqual(grant.input, request)
      assert.deepEqual(grant.current, items[0])
      assert.deepEqual(grant.write, [
        'set_metadata',
        '--with-library',
        'library',
        recordId,
        '--field',
        'title:' + value,
      ])
      await cli('review', root, preview.request, '--confirm-write')
      assert.equal((await call(edit.name, request)).status, 'verified')
      book.fields.title = value
      assert.deepEqual(await records(), expected)
      requests.push(request)
    }
  })
  await connect(config, 'app', async (call) => {
    for (const request of requests)
      assert.equal((await call(edit.name, request)).status, 'prior_confirmation')
    const { items, total } = await call(lookup.name)
    assert.equal(total, expected.length)
    assert.equal(items.length, total)
    for (const { recordId, fields } of expected)
      assert.deepEqual(items.find((item) => item.recordId === recordId)?.fields, fields)
  })
  assert.deepEqual(await records(), expected)
  return { lookup: lookup.name, edit: edit.name, renamed: expected.slice(edit.examples.length) }
}

async function exercise({ recipe, inputs, list, renames }, name, aliases) {
  const folder = await mkdtemp('/tmp/app-kit-')
  const root = join(folder, 'workspace')
  const records = () => list(join(root, 'state'))
  const rows = async () => (await records()).map(({ fields }) => fields)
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
    assert.equal(preview.writes, recipe.edit ? 6 : 3)
    assert.deepEqual(await readdir(folder), ['draft'])
    const flags = ['--approve', preview.approval, '--confirm-trials']
    if (recipe.lookup) flags.push('--confirm-lookup')
    const recorded = await cli(...command, ...flags)
    const expected = inputs
      .slice(0, 3)
      .map((row, i) =>
        recipe.edit ? { ...row, [recipe.edit.field]: recipe.edit.examples[i].value } : row,
      )
    assert.deepEqual(await rows(), expected)
    assert.ok(!(await readdir(root)).includes('adapter.mjs'))
    const { config, reader } = await connect(recorded.author, 'author', async (call) => {
      const { catalog, recording } = await call('a2m_catalog')
      assert.equal(recording.trace, recorded.evidence.trace)
      const inputs = catalog.actions[0].demos.map(({ args }) => project(args))
      const lesson = {
        tools: [{ name, inputs }],
        ...(recipe.lookup && { include: recipe.edit ? 'lookup_and_edit' : 'lookup' }),
      }
      const plan = await call('a2m_plan', lesson)
      assert.deepEqual(plan.plans[0].bindings, aliases)
      const published = await call('a2m_publish', lesson)
      assert.equal(published.pin, plan.pin)
      if (!recipe.lookup) return published
      const readOnly = await call('a2m_publish', recording.readOnlyExample)
      assert.notEqual(readOnly.pin, published.pin)
      return { ...published, reader: readOnly.config }
    })
    const requests = inputs
      .slice(3)
      .map((r, i) => ({ ...project(r), requestId: 'appkit-request-00' + i }))
    await connect(config, 'app', async (call, tools) => {
      assert.deepEqual(
        tools.map((t) => t.name),
        [name, recipe.lookup?.name, recipe.edit?.name].filter(Boolean),
      )
      for (const [i, request] of requests.entries()) {
        const p = await call(name, request)
        assert.equal(p.status, 'approval_required')
        assert.deepEqual(await rows(), expected)
        const grant = await cli('review', root, p.request)
        assert.deepEqual(grant.args, inputs[i + 3])
        assert.deepEqual(grant.read, recipe.read)
        assert.equal(grant.action, recipe.action.id)
        await cli('review', root, p.request, '--confirm-write')
        assert.equal((await call(name, request)).status, 'verified')
        expected.push(inputs[i + 3])
        assert.deepEqual(await rows(), expected)
      }
    })
    await connect(config, 'app', async (call) => {
      assert.equal((await call(name, requests[0])).status, 'prior_confirmation')
      const again = { ...requests[1], requestId: 'appkit-repeat-000' }
      const duplicate = await call(name, again)
      await cli('review', root, duplicate.request, '--confirm-write')
      assert.equal((await call(name, again)).status, 'already_present')
    })
    assert.deepEqual(await rows(), expected)
    if (reader)
      await connect(reader, 'app', async (call, tools) => {
        assert.deepEqual(
          tools.map((t) => t.name),
          [recipe.lookup.name],
        )
        assert.equal(tools[0].annotations.readOnlyHint, true)
        const result = await call(recipe.lookup.name)
        assert.equal(result.total, expected.length)
        const rows = result.items.map((r) => r.fields)
        if (recipe.format === 'lines') assert.deepEqual(rows, expected)
        for (const row of expected)
          assert.ok(rows.some((r) => Object.keys(row).every((k) => row[k] === r[k])))
        await assert.rejects(call(name, requests[0]), /APP_KIT_TOOL/)
        if (recipe.edit) await assert.rejects(call(recipe.edit.name, {}), /APP_KIT_TOOL/)
      })
    const edits = recipe.edit && (await renameBooks(config, root, recipe, records, renames))
    console.log(
      JSON.stringify({
        app: recipe.app,
        revision: recipe.revision,
        name,
        aliases,
        mapping: recorded.evidence.mapping,
        verified: inputs.slice(3),
        readOnly: recipe.lookup?.name,
        ...edits,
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
      list: async () => (await list()).map((song) => ({ fields: { song } })),
    },
    'queue_sample',
    { song: 'track' },
  ),
)
await withTasks((opts) =>
  exercise(opts, 'add_project_task', { title: 'title', project: 'project' }),
)
await withLibrary((opts) => exercise(opts, 'catalog_entry', { title: 'book', author: 'writer' }))
