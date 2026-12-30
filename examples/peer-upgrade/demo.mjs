import assert from 'node:assert/strict'
import { copyFile, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadTools } from '../../dist/capability.js'
import { catalogPin } from '../../dist/team/contract.js'
import { recording } from '../../dist/trace/session.js'
import { commands, using, verifyPlugin } from '../walkthrough/support.mjs'

export async function teachDelivery(root) {
  root = await realpath(root)
  const { run, read } = commands(root)
  for (const file of ['project.json', 'review.json', 'delivery-v2.mjs', 'items.csv'])
    await copyFile(new URL(file, import.meta.url), join(root, file))
  const approvals = await verifyPlugin(root, run)
  await run(
    'learn-dataset',
    'items.csv',
    '--name',
    'item_hall',
    '--column',
    'hall',
    '--tools',
    'tools',
  )
  const tools = join(root, 'tools')
  const grants = {
    allowOrigin: [],
    allowWrite: [],
    confirmSamples: true,
    allowPeer: [join(root, 'delivery.mjs')],
    allowPeerTool: ['delivery_zone', 'freight_cost'],
    allowDataset: [join(root, 'items.csv')],
  }
  const teacher = await recording(tools, join(root, 'original'), {
    ...grants,
    pin: catalogPin(await loadTools(tools)),
  })
  const { examples, name } = await read('project.json')
  for (const { input, output } of examples.slice(0, -1)) {
    teacher.begin(input)
    const { output: hall } = await teacher.step('item_hall', { key: input.item })
    const { output: zone } = await teacher.step('delivery_zone', { hall: hall.value })
    const { output: charge } = await teacher.step('freight_cost', {
      zone: zone.zone,
      grams: input.grams,
    })
    assert.deepEqual({ ...zone, ...charge }, output)
    teacher.finish(output)
  }
  const { workflow } = teacher.preview()
  assert.deepEqual(
    workflow.steps.map((s) => s.tool),
    ['item_hall', 'delivery_zone', 'freight_cost'],
  )
  const created = await teacher.create(name, examples.at(-1))
  assert.equal(created.mode, 'team')
  assert.equal(created.verification.passed, 3)
  const original = join(root, 'original', name)
  const policy = {
    ...grants,
    allowPeer: [...grants.allowPeer, join(root, 'delivery-v2.mjs')],
    recorded: true,
    pin: created.pin,
  }
  const args = [
    'refresh',
    'project.json',
    '--recorded',
    '--bundle',
    original,
    '--pin',
    created.pin,
    '--confirm-samples',
    '--replace-peer',
    'review.json',
    ...approvals,
    '--allow-peer',
    'delivery-v2.mjs',
    '--allow-dataset',
    'items.csv',
  ]
  return { root, original, policy, run, read, args, name }
}

export async function verifyUpgrade(session) {
  const { root, original, policy, run, read, args, name } = session
  const changed = await run(...args, '--out', 'updated')
  assert.equal(changed.status, 'refreshed')
  assert.notEqual(changed.pin, policy.pin)
  assert.equal(changed.verification.passed, 3)
  const before = await read('original/' + name + '/' + name + '.json')
  const after = await read('updated/' + name + '.json')
  assert.deepEqual(before, after)
  const versions = []
  for (const dir of [original, join(root, 'updated')]) {
    const peers = (await loadTools(join(dir, 'tools'))).filter(
      (t) => t.contract.provider === 'peer',
    )
    assert.equal(peers.length, 2)
    const { version } = peers[0].contract.server
    assert.ok(peers.every((t) => t.contract.server.version === version))
    versions.push(version)
  }
  assert.deepEqual(versions, ['1.0.0', '1.1.0'])
  const call = async (folder, approved) => {
    const config = (await read(folder + '/mcp.json')).mcpServers.any2mcp
    assert.deepEqual(
      config.args.flatMap((arg, i) => (arg === '--allow-peer' ? [config.args[i + 1]] : [])),
      [join(root, approved)],
    )
    return using(config, async ({ client, call }) => {
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        [name],
      )
      return call(name, { item: 'J64', grams: '1501' })
    })
  }
  const quote = await call('updated', 'delivery-v2.mjs')
  assert.deepEqual(quote, { zone: 'South', days: '4', cents: '1200' })
  assert.deepEqual(await call('original/' + name, 'delivery.mjs'), quote)
  return {
    versions,
    mode: changed.mode,
    verified: changed.verification.passed,
    roleCount: Object.keys(after.roles).length,
    quote,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-peer-upgrade-'))
  try {
    const result = await verifyUpgrade(await teachDelivery(root))
    console.log(JSON.stringify(result, null, 2))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}
