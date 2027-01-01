// Run only inside the disposable image. The owner reviews the CLI recipe,
// while the developer's agent sees examples and a declarative plan over MCP.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { appendFile, mkdtemp, readFile, rm, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { withMedia, withPlaylists, withAudacious, withFiles } from './media.mjs'
import { withLibrary } from './library.mjs'
import { withCalendar } from './calendar.mjs'
import { withTasks, withProjects, withDeadlines, withIntervals } from './tasks.mjs'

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

async function exercise(
  { recipe, inputs, list, renames, baseline = [], pinFile, write, addTwoTags, prepareHome },
  name,
  aliases,
  locked,
) {
  const folder = await mkdtemp('/tmp/app-kit-')
  const root = join(folder, 'workspace')
  const home = join(root, 'state')
  let stop
  const records = () => list(home)
  const rows = async () => (locked ? list() : (await records()).map(({ fields }) => fields))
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
    if (pinFile) command.push('--pin-file', pinFile)
    if (recipe.fileDirectory) command.push('--pin-inputs', recipe.fileDirectory)
    if (prepareHome) command.push('--prepare-home')
    const preview = await cli(...command)
    if (pinFile) assert.equal(preview.binary.config.path, pinFile)
    assert.deepEqual(preview.recipe, recipe)
    assert.equal(preview.executed, false)
    assert.equal(preview.writes, recipe.edit ? 6 : 3)
    if (recipe.fileDirectory) {
      const pins = await Promise.all(
        inputs.map(async ({ filename }) => {
          const path = join(recipe.fileDirectory, filename)
          return {
            path,
            sha256: createHash('sha256')
              .update(await readFile(path))
              .digest('hex'),
          }
        }),
      )
      assert.deepEqual(new Set(preview.binary.inputs), new Set(pins))
      assert.equal(preview.binary.home?.path, prepareHome ? home : undefined)
    }
    if (prepareHome) {
      assert.deepEqual(await readdir(home), [])
      stop = await prepareHome(home)
    } else assert.deepEqual(await readdir(folder), ['draft'])
    const flags = ['--approve', preview.approval, '--confirm-trials']
    if (recipe.lookup) flags.push('--confirm-lookup')
    const recorded = await cli(...command, ...flags)
    assert.deepEqual(recorded.evidence.readback, recipe.readback)
    const scope = preview.scope
    assert.equal(Boolean(scope), Boolean(locked))
    if (scope) {
      assert.deepEqual(recorded.evidence.scope, scope)
      const { trials } = await load(join(root, 'recording.json'))
      for (const [i, trial] of trials.entries()) {
        assert.deepEqual(
          trial.partitions.map((x) => x.before !== x.after),
          scope.reads.map((q) => q.value === inputs[i][scope.field]),
        )
      }
    }
    const expected = baseline.concat(
      inputs
        .slice(0, 3)
        .map((row, i) =>
          recipe.edit ? { ...row, [recipe.edit.field]: recipe.edit.examples[i].value } : row,
        ),
    )
    function ordered() {
      if (!scope || recipe.format !== 'lines') return expected
      return scope.reads.flatMap(({ value }) =>
        expected.filter((row) => row[scope.field] === value),
      )
    }
    const checkRows = async () => assert.deepEqual(await rows(), ordered())
    await checkRows()
    assert.ok(!(await readdir(root)).includes('adapter.mjs'))
    const { config, reader } = await connect(recorded.author, 'author', async (call) => {
      const { catalog, recording } = await call('a2m_catalog')
      assert.equal(recording.trace, recorded.evidence.trace)
      assert.deepEqual(recording.readback, recipe.readback)
      assert.equal(recording.scopeField, scope?.field)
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
    const fields = recipe.action.fields
    const utcField = Object.keys(fields).find((key) => fields[key] === 'utc')
    // Have a valid, approved request waiting while another booking takes
    // its slot. The server must notice this before dispatching the write.
    const iso = (ms) => new Date(ms).toISOString().slice(0, 19) + 'Z'
    const first = inputs[3]
    const conflictStart =
      recipe.timeWindow?.rejectOverlap &&
      Date.parse(first[utcField]) + (Number(first.minutes) - 30) * 60000
    const delayed = recipe.timeWindow?.rejectOverlap && {
      ...project({ ...first, [utcField]: iso(conflictStart), minutes: '30' }),
      requestId: 'pending-conflict-001',
    }
    if (delayed)
      await connect(config, 'app', async (call) => {
        const pending = await call(name, delayed)
        assert.deepEqual(pending.range, {
          startAt: iso(conflictStart),
          endAt: iso(conflictStart + 30 * 60000),
        })
        await cli('review', root, pending.request, '--confirm-write')
      })
    await connect(config, 'app', async (call, tools) => {
      assert.deepEqual(
        tools.map((t) => t.name),
        [name, recipe.lookup?.name, recipe.edit?.name].filter(Boolean),
      )
      for (const field of Object.keys(recipe.action.allowed ?? {})) {
        await assert.rejects(
          call(name, { ...requests[0], [aliases[field]]: 'Outside' }),
          /APP_KIT_INPUT/,
        )
        await checkRows()
      }
      for (const [i, request] of requests.entries()) {
        const p = await call(name, request)
        assert.equal(p.status, 'approval_required')
        await checkRows()
        const grant = await cli('review', root, p.request)
        assert.deepEqual(grant.args, inputs[i + 3])
        assert.deepEqual(grant.read, recipe.read)
        assert.deepEqual(grant.readback, recipe.readback)
        assert.deepEqual(grant.scope, scope)
        assert.equal(grant.action, recipe.action.id)
        if (recipe.fileDirectory) {
          assert.deepEqual(grant.program, preview.binary)
          assert.deepEqual(grant.write, write(inputs[i + 3]))
        }
        if (recipe.timeWindow) {
          assert.deepEqual(grant.timeWindow, recipe.timeWindow)
          const sample = inputs[i + 3]
          const start = sample[utcField]
          assert.equal(grant.range.startAt, start)
          if (sample.minutes)
            assert.equal(grant.range.endAt, iso(Date.parse(start) + Number(sample.minutes) * 60000))
          assert.deepEqual(grant.write, write(sample))
        }
        await cli('review', root, p.request, '--confirm-write')
        assert.equal((await call(name, request)).status, 'verified')
        expected.push(inputs[i + 3])
        await checkRows()
      }
    })
    await connect(config, 'app', async (call) => {
      if (recipe.timeWindow) {
        const outside = {
          ...requests[0],
          requestId: 'appkit-outside-000',
          [aliases[utcField]]: recipe.timeWindow.until,
        }
        await assert.rejects(call(name, outside), /APP_KIT_TIME_WINDOW/)
      }
      for (const r of requests) assert.equal((await call(name, r)).status, 'prior_confirmation')
      const again = { ...requests[1], requestId: 'appkit-repeat-000' }
      const duplicate = await call(name, again)
      await cli('review', root, duplicate.request, '--confirm-write')
      assert.equal((await call(name, again)).status, 'already_present')
    })
    await checkRows()
    if (recipe.timeWindow?.rejectOverlap) {
      await connect(config, 'app', async (call) => {
        const place = (startAt, minutes) =>
          call(name, {
            ...project({ ...first, [utcField]: startAt, minutes }),
            requestId: 'appkit-conflict-01',
          })
        await assert.rejects(call(name, delayed), /APP_KIT_TIME_CONFLICT/)
        const clash = await place(iso(conflictStart), '30')
        assert.equal(clash.status, 'approval_required')
        await assert.rejects(
          cli('review', root, clash.request, '--confirm-write'),
          /APP_KIT_TIME_CONFLICT/,
        )
        await assert.rejects(
          place(iso(Date.parse(recipe.timeWindow.until) - 60000), '10'),
          /APP_KIT_TIME_WINDOW/,
        )
        if (recorded.evidence.mapping.readAs?.[utcField]?.format === 'utc-minute')
          await assert.rejects(
            place(iso(Date.parse(recipe.timeWindow.from) + 1000), '15'),
            /APP_KIT_INPUT/,
          )
        await checkRows()
      })
    }
    if (locked) {
      const field = scope.field
      const scopeValue = inputs[1][field]
      const extra = { ...inputs[2], [field]: scopeValue }
      const lesson = {
        tools: [{ name: locked, inputs: inputs.slice(0, 3).map(project), scopeValue }],
      }
      const single = await connect(recorded.author, 'author', async (call) => {
        const plan = await call('a2m_plan', lesson)
        assert.deepEqual(plan.plans[0].fixed, { [field]: scopeValue })
        const published = await call('a2m_publish', lesson)
        assert.equal(published.pin, plan.pin)
        assert.notEqual(published.config, config)
        return { config: published.config, input: plan.inputSchemas[locked] }
      })
      const req = { ...project(extra), requestId: 'appkit-locked-list' }
      delete req[aliases[field]]
      await connect(single.config, 'app', async (call, tools) => {
        assert.deepEqual(tools[0].inputSchema, single.input)
        assert.deepEqual(
          tools.map((t) => t.name),
          [locked],
        )
        assert.deepEqual(
          Object.keys(tools[0].inputSchema.properties).sort(),
          Object.keys(req).sort(),
        )
        await assert.rejects(call(locked, { ...req, [aliases[field]]: inputs[0][field] }))
        const review = await call(locked, req)
        assert.equal(review.status, 'approval_required')
        const grant = await cli('review', root, review.request)
        assert.deepEqual(grant.args, extra)
        await checkRows()
        await cli('review', root, review.request, '--confirm-write')
        assert.equal((await call(locked, req)).status, 'verified')
      })
      await connect(single.config, 'app', async (call) =>
        assert.equal((await call(locked, req)).status, 'prior_confirmation'),
      )
      expected.push(extra)
      await checkRows()
    }
    if (reader)
      await connect(reader, 'app', async (call, tools) => {
        assert.deepEqual(
          tools.map((t) => t.name),
          [recipe.lookup.name],
        )
        assert.equal(tools[0].annotations.readOnlyHint, true)
        const result = await call(recipe.lookup.name)
        assert.equal(result.total, expected.length)
        if (recipe.timeWindow) {
          const where = inputs[3]
          const found = await call(recipe.lookup.name, { where })
          assert.equal(found.total, 1)
          assert.deepEqual(found.items[0].fields, where)
        }
        const rows = result.items.map((r) => r.fields)
        if (recipe.format === 'lines') assert.deepEqual(rows, ordered())
        if (scope) {
          const field = Object.keys(inputs[2]).find((k) => k !== scope.field)
          const where = { [field]: inputs[2][field] }
          const both = await call(recipe.lookup.name, { where })
          assert.equal(both.total, 2)
          assert.equal(new Set(both.items.map((r) => r.recordId)).size, 2)
          assert.equal(new Set(both.items.map((r) => r.fields[scope.field])).size, 2)
          const one = await call(recipe.lookup.name, {
            where: { ...where, [scope.field]: inputs[1][scope.field] },
          })
          assert.equal(one.total, 1)
          assert.deepEqual(one.items[0].fields, expected.at(-1))
          await assert.rejects(call(recipe.lookup.name, { where: { [scope.field]: 'Archive' } }))
        }
        for (const row of expected)
          assert.ok(rows.some((r) => Object.keys(row).every((k) => row[k] === r[k])))
        await assert.rejects(call(name, requests[0]), /APP_KIT_TOOL/)
        if (recipe.edit) await assert.rejects(call(recipe.edit.name, {}), /APP_KIT_TOOL/)
      })
    if (pinFile) {
      await connect(reader, 'app', async (call) => {
        await appendFile(pinFile, '\n# change after connecting\n')
        await assert.rejects(call(recipe.lookup.name), /APP_KIT_CHANGED/)
      })
      await checkRows()
    }
    if (addTwoTags) {
      await connect(config, 'app', async (call) => {
        const pending = {
          ...project({ ...inputs[0], start: '2025-04-25T09:10:00Z' }),
          requestId: 'appkit-drift-001',
        }
        const preview = await call(name, pending)
        await cli('review', root, preview.request, '--confirm-write')
        const unchanged = await addTwoTags(join(root, 'state'))
        await assert.rejects(call(recipe.lookup.name), /APP_KIT_SINGLE/)
        await assert.rejects(call(name, pending), /APP_KIT_SINGLE/)
        await unchanged()
      })
    }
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
        locked,
        count: expected.length,
      }),
    )
  } finally {
    await stop?.()
    await rm(folder, { recursive: true, force: true })
  }
}

// Keep one isolated, seeded application available to an external client.
// Only the checked-in synthetic lesson runs here. Every new write still needs
// an independent local review, including writes through the fixed tool.
async function studio({ recipe, list, baseline, pinFile }) {
  const calendar = Boolean(recipe.timeWindow)
  const root = '/tmp/studio'
  const source = '/tmp/recipe.json'
  const { writeFile } = await import('node:fs/promises')
  await writeFile(source, JSON.stringify(recipe), { flag: 'wx', mode: 0o600 })
  const record = ['record', source, '--out', root]
  if (pinFile) record.push('--pin-file', pinFile)
  const preview = await cli(...record)
  assert.equal(preview.writes, 3)
  assert.equal(preview.recipe.executable, calendar ? '/usr/bin/khal' : '/usr/bin/mpc')
  if (calendar) {
    assert.equal(preview.recipe.pages, 31)
    assert.equal(preview.recipe.timeWindow.rejectOverlap, true)
  } else
    assert.deepEqual(
      preview.scope.reads.map((q) => q.value),
      ['Focus', 'Liked'],
    )
  const { author } = await cli(
    ...record,
    '--approve',
    preview.approval,
    '--confirm-trials',
    '--confirm-lookup',
  )
  const initial = baseline.concat(recipe.examples.map((row) => row.args))
  if (calendar)
    assert.deepEqual(
      (await list()).map((row) => row.fields),
      initial,
    )
  else
    assert.deepEqual(
      await list(),
      preview.scope.reads.flatMap(({ value }) => initial.filter((row) => row.mix === value)),
    )
  const published = await connect(author, 'author', async (call) => {
    const { catalog, recording } = await call('a2m_catalog')
    const publish = async (lesson) => (await call('a2m_publish', lesson)).pin
    if (calendar) {
      const inputs = catalog.actions[0].demos.map(({ args }) => args)
      return {
        calendar: await publish({ tools: [{ name: 'schedule_event', inputs }], include: 'lookup' }),
        reader: await publish(recording.readOnlyExample),
      }
    }
    const inputs = catalog.actions[0].demos.map(({ args }) => ({
      playlist: args.mix,
      track: args.song,
    }))
    return {
      playlist: await publish({ tools: [{ name: 'add_to_playlist', inputs }], include: 'lookup' }),
      liked: await publish({ tools: [{ name: 'save_to_liked', inputs, scopeValue: 'Liked' }] }),
      reader: await publish(recording.readOnlyExample),
    }
  })
  console.log(JSON.stringify(published))
  await new Promise((resolve) => setTimeout(resolve, 60 * 60 * 1000))
}

if (process.argv[2] === 'calendar-studio') {
  await withCalendar(studio)
} else if (process.argv[2] === 'calendar') {
  await withCalendar((opts) =>
    exercise(opts, 'schedule_event', { topic: 'title', startAt: 'start', minutes: 'length' }),
  )
} else if (process.argv[2] === 'files') {
  await withFiles((opts, name) => exercise(opts, name, { filename: 'sample' }))
} else if (process.argv[2] === 'bridges') {
  await withIntervals((opts) =>
    exercise(opts, 'record_interval', { tag: 'label', start: 'startAt', minutes: 'duration' }),
  )
  await withAudacious((opts) => exercise(opts, 'append_sample', { filename: 'track' }))
} else if (process.argv[2] === 'todoman') {
  await withCalendar(
    (opts) => exercise(opts, 'create_desk_task', { title: 'task', due: 'deadline' }),
    'todoman',
  )
} else if (process.argv[2] === 'deadlines') {
  await withDeadlines((opts) =>
    exercise(opts, 'add_deadline', { title: 'task', tag: 'label', dueAt: 'due' }),
  )
} else if (process.argv[2] === 'studio') {
  await withPlaylists(studio)
} else if (process.argv[2] === 'playlists') {
  await withPlaylists((opts) =>
    exercise(opts, 'add_to_playlist', { mix: 'playlist', song: 'track' }, 'save_to_liked'),
  )
} else if (process.argv[2] === 'projects') {
  await withProjects((opts) =>
    exercise(opts, 'create_project_task', { project: 'group', title: 'task' }, 'queue_print_job'),
  )
} else {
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
}
