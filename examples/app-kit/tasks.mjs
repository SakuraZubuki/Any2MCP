// The draft a fresh agent designed from the installed guide and task help.
// https://taskwarrior.org/docs/commands/add/ and /docs/commands/export/
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { promisify } from 'node:util'

const run = promisify(execFile)
const add = (flags, { project, title }) => [...flags, 'add', 'project:' + project, '--', title]
const projectTask = {
  id: 'add_project_task',
  description: 'Add a task with a title to a project.',
  argv: add,
}

async function withDatabase(extraFlags, action) {
  assert.equal(process.platform, 'linux')
  assert.notEqual(process.getuid(), 0)
  await access('/.dockerenv')
  assert.ok(Object.keys(networkInterfaces()).every((name) => name === 'lo'))
  const db = await mkdtemp('/tmp/projects-')
  const executable = '/usr/bin/task'
  const flags = [
    'rc:/dev/null',
    'rc.data.location=' + db,
    'rc.verbose=nothing',
    'rc.json.array=on',
    ...extraFlags,
  ]
  const read = [...flags, 'export']
  const options = { timeout: 5000, env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', HOME: db } }
  const command = async (argv) => (await run(executable, argv, options)).stdout
  try {
    const revision = (await command(['--version'])).trim()
    const recipe = (inputs, fields, { id, description, argv } = projectTask) => ({
      app: 'Taskwarrior',
      revision,
      executable,
      read: [...read],
      format: 'json',
      idField: 'uuid',
      action: { id, description, fields },
      examples: inputs.slice(0, 3).map((args) => ({ args, argv: argv(flags, args) })),
    })
    const ids = []
    async function all() {
      const rows = JSON.parse(await command(read)).sort((a, b) => a.id - b.id)
      assert.ok(rows.length >= ids.length)
      const current = rows.map((r) => r.uuid)
      assert.equal(new Set(current).size, current.length)
      assert.deepEqual(current.slice(0, ids.length), ids)
      ids.push(...current.slice(ids.length))
      for (const { uuid, status } of rows) {
        assert.equal(status, 'pending')
        assert.ok(uuid)
      }
      return rows
    }
    return await action({ recipe, flags, command, all })
  } finally {
    await rm(db, { recursive: true, force: true })
  }
}

export async function withTasks(action) {
  return withDatabase([], ({ recipe, all }) => {
    const inputs = [
      { title: 'Order paper', project: 'Desk' },
      { title: 'Replace battery', project: 'Lamp' },
      { title: 'Print agenda', project: 'Workshop' },
      { title: 'Check sample 401', project: 'Orchid' },
      { title: '核对蓝色样品 52', project: 'Mint' },
    ]
    async function list() {
      return (await all()).map(({ uuid, description, project }) => ({
        recordId: uuid,
        fields: { title: description, project },
      }))
    }
    return action({ recipe: recipe(inputs, { title: 'text', project: 'id' }), inputs, list })
  })
}

export async function withDeadlines(action) {
  // Neither age nor proximity to the deadline may change an untouched export.
  const flags = ['rc.urgency.age.coefficient=0', 'rc.urgency.due.coefficient=0']
  return withDatabase(flags, ({ recipe, all, flags: options }) => {
    const inputs = [
      { title: 'Order paper', tag: 'Desk', dueAt: '2030-05-06T07:08:00Z' },
      { title: 'Close inventory', tag: 'Stock', dueAt: '2030-12-31T23:59:59Z' },
      { title: 'Open ledger', tag: 'Books', dueAt: '2031-01-01T00:00:00Z' },
      { title: 'Check leap day sample', tag: 'Review', dueAt: '2032-02-29T12:34:56Z' },
      { title: '核对三月样品', tag: 'Samples', dueAt: '2032-03-01T00:00:01Z' },
    ]
    const write = ({ title, tag, dueAt }) => [
      ...options,
      'add',
      'tags:' + tag,
      'due:' + dueAt.replace(/[-:]/g, ''),
      '--',
      title,
    ]
    const draft = recipe(
      inputs,
      { title: 'text', tag: 'id', dueAt: 'utc' },
      {
        id: 'add_due_task',
        description: 'Add a task with a title, one tag and a UTC deadline.',
        argv: (_, sample) => write(sample),
      },
    )
    draft.readback = { single: ['tags'], count: [...options, 'count'] }
    draft.timeWindow = { from: '2030-01-01T00:00:00Z', until: '2033-01-01T00:00:00Z' }
    draft.lookup = {
      name: 'find_due_task',
      description: 'Find tasks by title, tag and UTC deadline.',
      fields: ['title', 'tag', 'dueAt'],
    }

    // Read the full native export independently of the generated adapter.
    let previous = []
    async function list() {
      const rows = await all()
      assert.deepEqual(rows.slice(0, previous.length), previous)
      previous = rows
      return rows.map(({ uuid, description, due, tags }) => {
        assert.equal(tags.length, 1)
        const parts = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(due)
        assert.ok(parts)
        const [, year, month, day, hour, minute, second] = parts
        const dueAt = `${year}-${month}-${day}T${hour}:${minute}:${second}Z`
        assert.equal(new Date(dueAt).toISOString(), dueAt.slice(0, -1) + '.000Z')
        return { recordId: uuid, fields: { title: description, tag: tags[0], dueAt } }
      })
    }
    return action({ recipe: draft, inputs, list, write })
  })
}

export async function withProjects(action) {
  // Time passing must not change the exported urgency of an untouched task.
  return withDatabase(['rc.urgency.age.coefficient=0'], async ({ recipe, flags, command, all }) => {
    const projects = ['Workshop', 'Workshop.Print']
    const inputs = [
      { project: projects[0], title: 'Order paper' },
      { project: projects[1], title: 'Check ink levels' },
      { project: projects[0], title: 'Book the press' },
      { project: projects[1], title: 'Order paper' },
      { project: projects[0], title: '核对蓝色样品 52' },
    ]
    const draft = recipe(inputs, { project: 'text', title: 'text' })
    // A bare project: filter also includes descendants and other prefix matches.
    draft.read = [...flags, { scope: 'project', prefix: 'project.is:' }, 'export']
    draft.action.allowed = { project: projects }
    draft.lookup = {
      name: 'find_project_task',
      description: 'Find tasks by project and title.',
      fields: ['project', 'title'],
    }

    // Keep a same-title task outside both approved collections. Check its entire
    // native record through an unfiltered export on every independent read.
    const archive = { project: 'Workshop.Print.Archive', title: inputs[0].title }
    await command(add(flags, archive))
    const [original] = await all()
    assert.equal(original.project, archive.project)
    assert.equal(original.description, archive.title)
    async function list() {
      const [untouched, ...rows] = await all()
      assert.deepEqual(untouched, original)
      return rows.map(({ project, description }) => {
        assert.ok(projects.includes(project))
        return { project, title: description }
      })
    }
    const baseline = await list()
    assert.deepEqual(baseline, [])
    return action({ recipe: draft, inputs, list, baseline })
  })
}

// Verify the stored intervals without using the export command.
export async function withIntervals(action) {
  const inputs = [
    ['planning', '01T09:10', '35'],
    ['writing', '03T14:20', '85'],
    ['research', '07T11:45', '50'],
    ['Review', '09T08:15', '35'],
    ['Layout', '21T17:10', '65'],
  ].map(([tag, when, minutes]) => ({ tag, start: '2025-04-' + when + ':00Z', minutes }))
  const compact = (iso) => iso.replace(/[-:]/g, '')
  const write = ({ tag, start, minutes }) => [
    'track',
    'from',
    compact(start),
    'to',
    compact(
      new Date(Date.parse(start) + Number(minutes) * 60000).toISOString().replace('.000Z', 'Z'),
    ),
    tag,
    ':yes',
  ]
  const recipe = {
    app: 'timew',
    revision: '1.7.1',
    executable: '/usr/bin/timew',
    read: ['export', 'from', '20250401T000000Z', 'to', '20250501T000000Z', ':yes'],
    format: 'json',
    idField: 'start',
    readback: {
      keyInput: 'start',
      single: ['tags'],
      ordinal: { column: 'id', order: 'descending' },
      count: ['get', 'dom.tracked.count', ':yes'],
    },
    timeWindow: {
      from: '2025-04-01T00:00:00Z',
      until: '2025-05-01T00:00:00Z',
      rejectOverlap: true,
    },
    action: {
      id: 'record_interval',
      description: 'Record one complete interval in the isolated time log.',
      fields: { tag: 'id', start: 'utc', minutes: 'minutes' },
      allowed: { tag: inputs.map((x) => x.tag) },
    },
    examples: inputs.slice(0, 3).map((args) => ({ args, argv: write(args) })),
    lookup: {
      name: 'find_interval',
      description: 'Find intervals in this UTC month.',
      fields: ['tag', 'start', 'minutes'],
    },
  }
  const iso = (s) => s.replace(/^(....)(..)(..T..)(..)(..Z)$/, '$1-$2-$3:$4:$5')
  async function list(state) {
    const dir = state + '/.local/share/timewarrior/data/'
    assert.deepEqual(
      (await readdir(dir)).filter((f) => /^\d{4}-\d{2}\.data$/.test(f)),
      ['2025-04.data'],
    )
    const data = await readFile(dir + '2025-04.data', 'utf8')
    return data
      .trimEnd()
      .split('\n')
      .map((line) => {
        const [, a, b, tag] = /^inc (\d{8}T\d{6}Z) - (\d{8}T\d{6}Z) # (\w+)$/.exec(line)
        const start = iso(a)
        return {
          fields: { tag, start, minutes: String((Date.parse(iso(b)) - Date.parse(start)) / 60000) },
        }
      })
  }
  // Introduce a real two-tag interval after approval, outside the pending slot.
  async function addTwoTags(state) {
    const file = state + '/.local/share/timewarrior/data/2025-04.data'
    const before = await readFile(file, 'utf8')
    const extra = { ...inputs[0], start: '2025-04-26T09:10:00Z' }
    await run(recipe.executable, [...write(extra), 'writing'], {
      cwd: state,
      env: { HOME: state, TZ: 'UTC', PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
      timeout: 4000,
    })
    const after = before + 'inc 20250426T091000Z - 20250426T094500Z # planning writing\n'
    assert.equal(await readFile(file, 'utf8'), after)
    return async () => assert.equal(await readFile(file, 'utf8'), after)
  }
  await action({ recipe, inputs, list, write, addTwoTags })
}
