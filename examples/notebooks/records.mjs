import assert from 'node:assert/strict'
import { isDeepStrictEqual as equal } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

const read = 'web_read'
const open = 'web_open_document'
const search = 'web_search_documents'
const action = (tool) => tool?._meta?.['any2mcp/stored-action']

async function usingService(cli, dir, pin, readOnly, run) {
  const client = new Client({ name: 'notebook-records', version: '1.0.0' })
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          cli,
          'live-serve',
          dir,
          '--pin',
          pin,
          '--confirm-open',
          '--confirm-store',
          readOnly ? '--read-only' : '--confirm-edit',
        ],
      }),
    )
    const { tools, nextCursor } = await client.listTools()
    const catalog = new Map(tools.map((tool) => [tool.name, tool]))
    assert.ok(
      !nextCursor && catalog.size === tools.length && catalog.has(read) && catalog.has(open),
    )
    if (readOnly) {
      for (const tool of tools) {
        assert.ok([read, open, search].includes(tool.name))
        assert.ok(tool.annotations?.readOnlyHint && !tool.annotations.destructiveHint)
        assert.ok(['read', 'navigate'].includes(action(tool)))
      }
    }

    let revision
    async function call(name, input = {}) {
      assert.ok(catalog.has(name))
      const result = await client.callTool({ name, arguments: input })
      const state = result.structuredContent
      assert.ok(!result.isError && state, 'MCP operation failed: ' + name)
      assert.ok(state.controls.every((c) => !c.tool || catalog.has(c.tool)))
      if (name !== read) assert.ok(state.applied === true, 'No change from ' + name)
      const writing = !catalog.get(name).annotations?.readOnlyHint
      assert.ok(Number.isSafeInteger(state.appData.revision))
      if (revision !== undefined)
        assert.equal(state.appData.revision, writing ? revision + 1 : revision)
      assert.equal(state.appData.changed === true, writing)
      revision = state.appData.revision
      return state
    }
    return await run(await call(read), call, catalog)
  } finally {
    await client.close()
  }
}

function editable(state, catalog) {
  const fields = state.controls.filter(
    (c) => c.kind === 'text' && !c.disabled && action(catalog.get(c.tool)) === 'change',
  )
  assert.equal(fields.length, 2)
  const multiline = (c) => catalog.get(c.tool).description.includes('(multiline text)')
  const body = fields.find(multiline)
  const title = fields.find((c) => !multiline(c))
  assert.ok(body && title)
  return { title, body }
}

// Reuse an initial empty editor if present. Otherwise create a draft once.
// After renaming it, the old active title is no longer a valid write target.
export async function seed(cli, dir, pin, notes) {
  assert.equal(new Set(notes.map((n) => n.title.normalize('NFC'))).size, notes.length)
  return usingService(cli, dir, pin, false, async (start, call, catalog) => {
    assert.equal(start.appData.revision, 0)
    if (start.documents) {
      assert.equal(start.documents.titles.length, 1)
      const first = editable(start, catalog)
      assert.ok(first.title.value === '' && first.body.value === '')
    }
    let state = start
    const titles = []
    for (const note of notes) {
      if (titles.length || !state.documents) {
        const create = state.controls.filter(
          (c) => c.kind === 'press' && !c.disabled && action(catalog.get(c.tool)) === 'create',
        )
        assert.equal(create.length, 1)
        state = await call(create[0].tool)
      }
      assert.equal(state.documents.titles.length, titles.length + 1)
      for (const key of ['title', 'body']) {
        const field = editable(state, catalog)[key]
        const value = note[key]
        if (field.value !== value)
          state = await call(field.tool, { document: state.documents.active, value })
        assert.ok(state.documents.active === note.title)
        assert.ok(editable(state, catalog)[key].value === value)
      }
      titles.unshift(note.title)
      assert.ok(equal(state.documents.titles, titles))
    }
    return state
  })
}

// The read-only catalog omits both field tools. In these layouts an optional
// empty search field precedes the visible title and body editors.
export async function audit(cli, dir, pin, notes) {
  return usingService(cli, dir, pin, true, async (start, call) => {
    const expected = [...notes].reverse()
    const titles = expected.map((note) => note.title)
    assert.ok(equal(start.documents?.titles ?? [], titles))
    const records = []
    let state = start
    for (const note of expected) {
      if (state.documents.active !== note.title) state = await call(open, { row: note.title })
      assert.ok(state.documents.active === note.title && equal(state.documents.titles, titles))
      const fields = state.controls.filter((c) => c.kind === 'text')
      if (fields.length === 3) assert.ok(fields.shift().value === '')
      assert.equal(fields.length, 2)
      const [title, body] = fields.map((c) => c.value)
      assert.ok(title === note.title && body === note.body, 'Document readback differs')
      records.push({ title, body })
    }
    return { ...start, records }
  })
}
