// The draft a fresh agent designed from the installed guide and task help.
// https://taskwarrior.org/docs/commands/add/ and /docs/commands/export/
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { access, mkdtemp, rm } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import { promisify } from 'node:util'

const run = promisify(execFile)
export async function withTasks(action) {
  assert.equal(process.platform, 'linux')
  assert.notEqual(process.getuid(), 0)
  await access('/.dockerenv')
  assert.ok(Object.keys(networkInterfaces()).every((name) => name === 'lo'))
  const db = await mkdtemp('/tmp/projects-')
  const executable = '/usr/bin/task'
  const flags = ['rc:/dev/null', 'rc.data.location=' + db, 'rc.verbose=nothing', 'rc.json.array=on']
  const read = [...flags, 'export']
  const inputs = [
    { title: 'Order paper', project: 'Desk' },
    { title: 'Replace battery', project: 'Lamp' },
    { title: 'Print agenda', project: 'Workshop' },
    { title: 'Check sample 401', project: 'Orchid' },
    { title: '核对蓝色样品 52', project: 'Mint' },
  ]
  const options = { timeout: 5000, env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', HOME: db } }
  try {
    const { stdout } = await run(executable, ['--version'], options)
    const recipe = {
      app: 'Taskwarrior',
      revision: stdout.trim(),
      executable,
      read,
      format: 'json',
      idField: 'uuid',
      action: {
        id: 'add_project_task',
        description: 'Add a task with a title to a project.',
        fields: { title: 'text', project: 'id' },
      },
      examples: inputs.slice(0, 3).map((args) => ({
        args,
        argv: [...flags, 'add', 'project:' + args.project, '--', args.title],
      })),
    }
    const ids = []
    async function list() {
      const { stdout } = await run(executable, read, options)
      const rows = JSON.parse(stdout).sort((a, b) => a.id - b.id)
      assert.ok(rows.length >= ids.length)
      const current = rows.map((r) => r.uuid)
      assert.equal(new Set(current).size, current.length)
      assert.deepEqual(current.slice(0, ids.length), ids)
      ids.push(...current.slice(ids.length))
      return rows.map(({ uuid, description, project, status }) => {
        assert.equal(status, 'pending')
        assert.ok(uuid)
        return { recordId: uuid, fields: { title: description, project } }
      })
    }
    return await action({ recipe, inputs, list })
  } finally {
    await rm(db, { recursive: true, force: true })
  }
}
