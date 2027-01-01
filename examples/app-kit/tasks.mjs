// The draft a fresh agent designed from the installed guide and task help.
// https://taskwarrior.org/docs/commands/add/ and /docs/commands/export/
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { promisify } from 'node:util'

const run = promisify(execFile)
const add = (flags, { project, title }) => [...flags, 'add', 'project:' + project, '--', title]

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
    const recipe = (inputs, fields) => ({
      app: 'Taskwarrior',
      revision,
      executable,
      read: [...read],
      format: 'json',
      idField: 'uuid',
      action: {
        id: 'add_project_task',
        description: 'Add a task with a title to a project.',
        fields,
      },
      examples: inputs.slice(0, 3).map((args) => ({ args, argv: add(flags, args) })),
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
