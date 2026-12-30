import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, before } from 'node:test'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { learned } from '../dist/capability.js'
import { resolveGrants } from '../dist/grants.js'
import { inspect } from '../dist/generate/inspect.js'
import { rebindPeers, verifyPeerReviews } from '../dist/generate/rebind-peer.js'
import { refresh } from '../dist/generate/refresh.js'
import { teachDelivery, verifyUpgrade } from '../examples/peer-upgrade/demo.mjs'

let root, old, checked, review, sheet, nextCode, bundle
const json = async (file, data) => writeFile(file, JSON.stringify(data), { mode: 0o600 })
const project = () => [join(root, 'project.json')]
const refusal = (code) => ({ message: 'REFRESH_PEER_' + code })
async function variant(from, to) {
  const next = nextCode.replace(from, to)
  assert.notEqual(next, nextCode)
  const folder = await mkdtemp(join(root, 'candidate-'))
  const file = join(folder, 'approved.mjs')
  const data = join(folder, 'review.json')
  await writeFile(file, next)
  const digest = createHash('sha256').update(next).digest('hex')
  await json(data, { ...review, next: digest })
  const policy = { ...old.policy, allowPeer: [join(root, 'delivery.mjs'), file] }
  const captured = await inspect(project(), old.original, policy)
  return { captured, data, file, folder, policy }
}
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'any2mcp-peer-review-'))
  old = await teachDelivery(root)
  root = old.root
  checked = await inspect(project(), old.original, old.policy)
  sheet = join(root, 'review.json')
  review = await old.read('review.json')
  nextCode = await readFile(join(root, 'delivery-v2.mjs'), 'utf8')
  bundle = await readFile(join(old.original, 'mcp.json'), 'utf8')
})
after(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

test('refresh --recorded upgrades both peer aliases, preserves roles, replays business cases and leaves the original usable', async () => {
  const result = await verifyUpgrade(old)
  assert.deepEqual(result, {
    versions: ['1.0.0', '1.1.0'],
    mode: 'team',
    verified: 3,
    roleCount: 2,
    quote: { zone: 'South', days: '4', cents: '1200' },
  })
  const report = await old.read('updated/report.json')
  assert.equal(report.maintenance.recorded, true)
  assert.deepEqual(report.maintenance.rounds[0].relearned.sort(), ['delivery_zone', 'freight_cost'])
  assert.equal(report.maintenance.diagnosis.summary.passed, 3)
  assert.doesNotMatch(
    JSON.stringify(report),
    /X17|Y38|Z12|H-40|H-20|delivery-v2\.mjs|review\.json|\/private\/|\.csv/,
  )
  assert.equal(await readFile(join(old.original, 'mcp.json'), 'utf8'), bundle)
})

test('every review, alias, source and example is preflighted before any SDK transport starts', async (t) => {
  const starts = t.mock.method(StdioClientTransport.prototype, 'start', async () => {
    throw new Error('unexpected start')
  })
  const file = join(root, 'invalid-review.json')
  const invalid = async (data, code) => {
    await json(file, data)
    await assert.rejects(rebindPeers(checked, [file]), refusal(code))
  }
  assert.deepEqual(await rebindPeers(checked, []), new Map())
  await assert.rejects(rebindPeers(checked, [sheet, sheet]), refusal('SCOPE'))
  await assert.rejects(rebindPeers(checked, [sheet, join(root, 'missing')]), refusal('FILE'))
  await assert.rejects(rebindPeers(checked, Array(17).fill(sheet)), refusal('SCOPE'))
  await invalid({ ...review, next: review.previous }, 'SCOPE')
  await invalid({ ...review, previous: review.next, next: review.previous }, 'SCOPE')
  await invalid({ ...review, next: '0'.repeat(64) }, 'SCOPE')
  await invalid({ ...review, previous: '0'.repeat(64) }, 'SCOPE')
  await invalid({ ...review, version: 2 }, 'FILE')
  await invalid({ ...review, path: 'not-a-source' }, 'FILE')
  await invalid(
    { ...review, examples: { delivery_zone: review.examples.delivery_zone } },
    'COVERAGE',
  )
  await invalid(
    { ...review, examples: { ...review.examples, legacyLabel: review.examples.delivery_zone } },
    'COVERAGE',
  )
  for (const [change, code] of [
    [(r) => r.pop(), 'FILE'],
    [(r) => r.push(r[0]), 'EXAMPLES'],
    [(r) => (r[1].output = r[0].output), 'EXAMPLES'],
    [(r) => (r[1].input.hall = 'not a matching value'), 'EXAMPLES'],
    [(r) => (r[2].output.zone = 'Unknown'), 'EXAMPLES'],
    [(r) => (r[1].input.other = 'do not echo this'), 'EXAMPLES'],
    [(r) => (r[2].path = 'not an option'), 'FILE'],
  ]) {
    const data = structuredClone(review)
    change(data.examples.delivery_zone)
    await invalid(data, code)
  }
  for (const contents of [
    Buffer.alloc(512 * 1024 + 1),
    Buffer.from([255, 254]),
    '{"version":1,"v\\u0065rsion":1}',
    JSON.stringify(review).replace('"version":', '"v\\u0065rsion":1,"version":'),
    '{"examples":"hidden sample"',
  ]) {
    await writeFile(file, contents)
    await assert.rejects(rebindPeers(checked, [sheet, file]), refusal('FILE'))
  }
  if (process.platform !== 'win32') {
    const link = join(root, 'link.json')
    await symlink(sheet, link)
    await assert.rejects(rebindPeers(checked, [link]), refusal('FILE'))
  }
  for (const patch of [
    { allowPeer: [old.policy.allowPeer[0]] },
    { allowPeer: [old.policy.allowPeer[1]] },
    { allowPeerTool: ['delivery_zone'] },
    { only: ['delivery_zone'] },
    { confirmSamples: false },
  ])
    await assert.rejects(
      rebindPeers({ ...checked, base: { ...checked.base, ...patch } }, [sheet]),
      refusal('SCOPE'),
    )
  const moved = await variant('1.1.0', '1.1.1')
  await writeFile(moved.file, nextCode)
  await assert.rejects(rebindPeers(moved.captured, [moved.data]), refusal('SOURCE_CHANGED'))
  assert.equal(starts.mock.callCount(), 0)
})

test('merging sources, colliding local aliases or repeating a method cannot start a service', async (t) => {
  const starts = t.mock.method(StdioClientTransport.prototype, 'start', async () => {
    throw new Error('unexpected start')
  })
  const extra = await variant('1.1.0', '1.0.1')
  const previous = JSON.parse(await readFile(extra.data, 'utf8')).next
  const base = {
    ...checked.base,
    allowPeer: [...old.policy.allowPeer, extra.file],
    allowPeerTool: [...old.policy.allowPeerTool, 'route_alt'],
  }
  const grants = await resolveGrants(base)
  const task = checked.tasks[0]
  const zone = task.original.tools.find((item) => item.name === 'delivery_zone')
  const withAlias = (name, sourceDigest) => {
    const entry = learned({
      ...zone,
      name,
      path: '/' + name,
      contract: { ...zone.contract, name, sourceDigest },
    })
    const other = { ...task, original: { ...task.original, tools: [entry] } }
    return { ...checked, base, grants, tasks: [task, other] }
  }
  const examples = { route_alt: review.examples.delivery_zone }
  await json(extra.data, { previous, next: review.next, version: 1, examples })
  await assert.rejects(
    rebindPeers(withAlias('route_alt', previous), [sheet, extra.data]),
    refusal('SCOPE'),
  )
  await assert.rejects(rebindPeers(withAlias('delivery_zone', previous), [sheet]), refusal('SCOPE'))
  await json(extra.data, { ...review, examples: { ...review.examples, ...examples } })
  await assert.rejects(
    rebindPeers(withAlias('route_alt', review.previous), [extra.data]),
    refusal('SCOPE'),
  )
  assert.equal(starts.mock.callCount(), 0)
})

test('both live server identities, effect declarations and exact tool schemas must match before any upgrade', async () => {
  for (const [from, to, code] of [
    ["version: '1.1.0'", "version: '1.0.0'", 'VERSION'],
    ['museum-logistics', 'other-museum', 'INTERFACE'],
    ["'estimateFreight'", "'estimatePrice'", 'INTERFACE'],
    ['min(4).max(4)', 'min(3).max(4)', 'INTERFACE'],
    ['openWorldHint: false', 'openWorldHint: true', 'INTERFACE'],
    ['readOnlyHint: true', 'readOnlyHint: false', 'INTERFACE'],
  ]) {
    const { captured, data } = await variant(from, to)
    await assert.rejects(rebindPeers(captured, [data]), refusal(code))
  }
})

test('paired replay rejects changed charges, including a discrepancy isolated to the holdout', async () => {
  for (const [from, to, code] of [
    ['rate: 180n', 'rate: 181n', 'TRAINING'],
    ['rate: 300n', 'rate: 301n', 'HOLDOUT'],
  ]) {
    const { captured, data } = await variant(from, to)
    await assert.rejects(rebindPeers(captured, [data]), refusal(code))
  }
  const file = join(root, 'wrong-answer.json')
  const data = structuredClone(review)
  data.examples.delivery_zone[0].output.days = '9'
  await json(file, data)
  await assert.rejects(rebindPeers(checked, [file]), refusal('TRAINING'))
})

test('shared fingerprints are verified once and final review bytes remain bound until publication', async () => {
  const file = join(root, 'duplicate-consumers.json')
  await json(file, review)
  const consumer = { ...checked, tasks: [...checked.tasks, ...checked.tasks] }
  const updates = await rebindPeers(consumer, [file])
  assert.equal(updates.size, 2)
  for (const original of checked.tasks[0].original.tools) {
    const next = updates.get(original.evidence.fingerprint)
    if (original.contract.provider !== 'peer') {
      assert.equal(next, undefined)
      continue
    }
    assert.equal(next.name, original.name)
    assert.equal(next.contract.schemaDigest, original.contract.schemaDigest)
    assert.equal(next.contract.sourceDigest, review.next)
    assert.equal(next.contract.server.version, '1.1.0')
    assert.notEqual(next.evidence.fingerprint, original.evidence.fingerprint)
  }
  await verifyPeerReviews(consumer)
  await writeFile(file, JSON.stringify(review) + '\n')
  await assert.rejects(verifyPeerReviews(consumer), refusal('REVIEW_CHANGED'))
})

test('a business regression outside the plugin examples blocks publication without replacing the original', async () => {
  // East has no price example on the peer review sheet, but it is needed by
  // the first example of the recorded task.
  const { policy, data, folder } = await variant('rate: 120n', 'rate: 121n')
  const out = join(folder, 'unpublished')
  await assert.rejects(
    refresh(project(), old.original, { ...policy, replacePeer: [data] }, out),
    /REFRESH_REVIEW_RESULT/,
  )
  assert.deepEqual((await readdir(folder)).sort(), ['approved.mjs', 'review.json'])
  assert.equal(await readFile(join(old.original, 'mcp.json'), 'utf8'), bundle)
})
