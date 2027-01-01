import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises'
import { learn, catalogSchema } from '../dist/app-kit/contract.js'
import { init, plan, snapshot, publish, openService } from '../dist/app-kit/workspace.js'

const samples = [
  ['case1', 'west'],
  ['case2', 'east'],
  ['case3', 'north'],
]
const inputs = samples.map(([ticket, team]) => ({ ticket, team }))
const lesson = { tools: [{ name: 'dispatch_ticket', inputs }] }
function catalog() {
  const demos = samples.map(([ref, owner]) => ({ args: { owner, ref }, observed: { ref, owner } }))
  return catalogSchema.parse({
    app: 'Queue',
    revision: '7',
    actions: [
      { id: 'assign', description: 'Assign to a queue', fields: { owner: 'id', ref: 'id' }, demos },
    ],
  })
}
test('a previously unseen app needs a unique action, distinct columns and separate held-out evidence', () => {
  const data = catalog()
  const [p] = learn(data, lesson)
  assert.deepEqual(p.bindings, { ref: 'ticket', owner: 'team' })
  assert.equal(p.action, 'assign')
  const other = structuredClone(data.actions[0])
  other.id = 'forward'
  other.demos.at(-1).args.ref = 'different'
  other.demos.at(-1).observed.ref = 'different'
  data.actions.push(other)
  assert.throws(() => learn(data, lesson), /AMBIGUOUS_ACTION/)
  data.actions.pop()
  const ambiguous = structuredClone(lesson)
  for (let i = 0; i < 2; i++) {
    const row = data.actions[0].demos[i]
    row.args.ref = row.observed.ref = row.args.owner
    const input = ambiguous.tools[0].inputs[i]
    input.ticket = input.team
  }
  assert.throws(() => learn(data, ambiguous), /NO_UNIQUE_BINDING/)
  const wrong = catalog()
  wrong.actions[0].demos.at(-1).observed.owner = 'east'
  assert.throws(() => learn(wrong, lesson), /DEMO_READBACK/)
  const repeated = catalog()
  repeated.actions[0].demos[2] = repeated.actions[0].demos[0]
  assert.throws(
    () =>
      learn(repeated, { tools: [{ name: 'route', inputs: [inputs[0], inputs[1], inputs[0]] }] }),
    /REPEATED_DEMO/,
  )
})

test('a bundle declaration offers no executable actions and changing it invalidates the service', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-declaration-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const app = join(dir, 'Queue.app')
  const info = join(app, 'Contents', 'Info.plist')
  const xml =
    '<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>org.sample.Queue</string><key>CFBundleVersion</key><string>7</string><key>CFBundleURLTypes</key><array><dict><key>CFBundleURLSchemes</key><array><string>queue</string><string>oauth-link</string><string>queue</string></array></dict></array></dict></plist>'
  await mkdir(dirname(info), { recursive: true })
  await writeFile(info, xml)
  const { root, target, verified, actions } = await init(join(dir, 'new', 'workspace'), { app })
  assert.equal(actions, 0)
  assert.deepEqual(verified, [])
  assert.deepEqual(target.schemes, ['queue'])
  await writeFile(join(root, 'catalog.json'), JSON.stringify(catalog()))
  // A throwing module must not be loaded at any authoring step.
  await writeFile(join(root, 'adapter.mjs'), "throw Error('unreviewed')")
  const s = await snapshot(root)
  const r = await publish(s, lesson)
  assert.deepEqual(await publish(s, lesson), r)
  const reordered = {
    tools: [
      { name: 'dispatch_ticket', inputs: inputs.map(({ ticket, team }) => ({ team, ticket })) },
    ],
  }
  assert.equal(plan(s, reordered).pin, r.pin)
  const old = await readFile(r.config)
  await writeFile(r.config, '{}')
  await assert.rejects(publish(s, lesson), /CONFIG_CHANGED/)
  await writeFile(r.config, old)
  await writeFile(info, xml.replace('>7<', '>8<'))
  await assert.rejects(openService(root, r.pin), /APP_CHANGED/)
})
