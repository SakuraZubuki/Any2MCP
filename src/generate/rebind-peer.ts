import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { resolve } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { learned, type Capability } from '../capability.js'
import { isWrite } from '../catalog.js'
import { safeName, validate, type PeerContract } from '../peer/contract.js'
import { withPeer } from '../peer/session.js'
import { checkSource, hash, type PeerSource } from '../peer/source.js'
import { parseJson } from '../strict-json.js'
import type { Inspection } from './inspect.js'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const samples = z
  .array(z.strictObject({ input: z.unknown(), output: z.unknown() }))
  .min(3)
  .max(12)
const review = z.strictObject({
  version: z.literal(1),
  previous: digest,
  next: digest,
  examples: z.record(safeName, samples),
})
type Alias = Capability & { contract: PeerContract }
type Row = Record<string, string>
type Case = { input: Row; output: Row }
type Method = { old: Alias; cases: Case[] }
type Plan = { before: PeerSource; after: PeerSource; methods: Method[] }
type Receipt = { file: string; digest: string }
const receipts = new WeakMap<Inspection, Receipt[]>()

class Refusal extends Error {
  constructor(reason: string) {
    super('REFRESH_PEER_' + reason)
  }
}

// Read exactly the regular file that was checked, never a directive from JSON.
// Keep the byte digest separately for later checks without retaining samples.
async function read(file: string) {
  try {
    const before = await lstat(file)
    if (!before.isFile() || !before.size || before.size > 512 * 1024) throw new Error()
    const handle = await open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    try {
      const buf = Buffer.alloc(before.size + 1)
      const { bytesRead } = await handle.read(buf, 0, buf.length, 0)
      if (bytesRead !== before.size) throw new Error()
      for (const stat of [await handle.stat(), await lstat(file)])
        if (
          !stat.isFile() ||
          stat.size !== before.size ||
          stat.dev !== before.dev ||
          stat.ino !== before.ino ||
          stat.ctimeMs !== before.ctimeMs
        )
          throw new Error()
      return buf.subarray(0, bytesRead)
    } finally {
      await handle.close()
    }
  } catch {
    throw new Refusal('FILE')
  }
}
async function sheet(file: string) {
  try {
    const bytes = await read(file)
    return { document: review.parse(parseJson(bytes)), receipt: { file, digest: hash(bytes) } }
  } catch {
    throw new Refusal('FILE')
  }
}
async function unchanged(items: Receipt[]) {
  for (const item of items)
    if (hash(await read(item.file)) !== item.digest) throw new Refusal('REVIEW_CHANGED')
}
export async function verifyPeerReviews(checked: Inspection) {
  const bound = receipts.get(checked)
  if (!bound) throw new Refusal('REVIEW_CHANGED')
  await unchanged(bound)
}

function casesFor(c: PeerContract, rows: z.infer<typeof samples>): Case[] {
  try {
    const cases = rows.map((row) => ({
      input: validate(row.input, c.inputs, 'EXAMPLES'),
      output: validate(row.output, c.outputs, 'EXAMPLES'),
    }))
    if (
      new Set(cases.map((r) => JSON.stringify(r.input))).size !== cases.length ||
      new Set(cases.slice(0, -1).map((r) => JSON.stringify(r.output))).size < 2
    )
      throw new Error()
    return cases
  } catch {
    throw new Refusal('EXAMPLES')
  }
}

async function bytes(source: PeerSource) {
  try {
    return await checkSource(source)
  } catch {
    throw new Refusal('SOURCE_CHANGED')
  }
}
async function prepare(checked: Inspection, files: string[]) {
  const { tasks, grants, base } = checked
  if (!base.confirmSamples || files.length > 16) throw new Refusal('SCOPE')
  const allowed = new Set((base.allowPeer ?? []).map((p) => resolve(p)))
  const tools = tasks.flatMap((t) => t.original.tools)
  const peers = tools.filter((t): t is Alias => t.contract.provider === 'peer')
  const used = new Set(peers.map((t) => t.contract.sourceDigest))
  const seen = new Set<string>()
  const sheets: Receipt[] = []
  const plans: Plan[] = []
  for (const file of files) {
    const { document, receipt } = await sheet(resolve(file))
    const { previous, next, examples } = document
    const before = grants.peers.get(previous),
      after = grants.peers.get(next)
    if (
      !before ||
      !after ||
      before.sourceDigest !== previous ||
      after.sourceDigest !== next ||
      !allowed.has(before.file) ||
      !allowed.has(after.file) ||
      !used.has(previous) ||
      used.has(next) ||
      seen.has(previous) ||
      seen.has(next)
    )
      throw new Refusal('SCOPE')
    seen.add(previous)
    seen.add(next)
    const unique = new Map<string, Alias>()
    for (const t of peers)
      if (t.contract.sourceDigest === previous) unique.set(t.evidence.fingerprint, t)
    const selected = [...unique.values()]
    const operations = new Set<string>()
    const methods: Method[] = []
    if (Object.keys(examples).length !== selected.length) throw new Refusal('COVERAGE')
    for (const old of selected) {
      const c = old.contract
      if (!Object.hasOwn(examples, old.name)) throw new Refusal('COVERAGE')
      if (
        !base.allowPeerTool?.includes(old.name) ||
        isWrite(old) ||
        (base.only?.length && !base.only.includes(old.name)) ||
        operations.has(c.operation) ||
        tools.some(
          (t) =>
            t.name.toLowerCase() === old.name.toLowerCase() &&
            t.evidence.fingerprint !== old.evidence.fingerprint,
        ) ||
        !same(c.server, selected[0]!.contract.server)
      )
        throw new Refusal('SCOPE')
      operations.add(c.operation)
      methods.push({ old, cases: casesFor(c, examples[old.name]!) })
    }
    plans.push({ before, after, methods })
    sheets.push(receipt)
  }
  // Do not start even the first process until every plan, alias, example,
  // source and authorization in the requested batch has been checked.
  for (const { before, after } of plans) {
    await bytes(before)
    await bytes(after)
  }
  await unchanged(sheets)
  return { plans, sheets }
}

async function inspect(plan: Plan, next: boolean) {
  const data = await bytes(next ? plan.after : plan.before)
  try {
    const server = await withPeer(data, async (peer) => {
      const old = plan.methods[0]!.old.contract.server
      if (peer.server.name !== old.name) throw new Error()
      const changed = peer.server.version !== old.version
      if (changed !== next) return null
      for (const {
        old: { contract: c },
      } of plan.methods) {
        const live = await peer.select(c.operation)
        if (
          live.operation !== c.operation ||
          live.schemaDigest !== c.schemaDigest ||
          !same(live.inputs, c.inputs) ||
          !same(live.outputs, c.outputs)
        )
          throw new Error()
      }
      return peer.server
    })
    if (!server) throw new Refusal('VERSION')
    return server
  } catch (e) {
    throw e instanceof Refusal ? e : new Refusal('INTERFACE')
  }
}

// A verified byte snapshot, never a path looked up again by a worker, is
// handed to each new process. The holdout gets a separate process per side.
async function exercise(source: PeerSource, c: PeerContract, cases: Case[], holdout: boolean) {
  const data = await bytes(source)
  try {
    await withPeer(data, async (peer) => {
      for (const row of holdout ? cases.slice(-1) : cases.slice(0, -1)) {
        const actual = await peer.invoke(c, row.input)
        if (!same(actual, row.output)) throw new Error()
      }
    })
  } catch {
    throw new Refusal(holdout ? 'HOLDOUT' : 'TRAINING')
  }
  await bytes(source)
}

export async function rebindPeers(
  checked: Inspection,
  files: string[],
): Promise<Map<string, Capability>> {
  receipts.delete(checked)
  const updates = new Map<string, Capability>()
  if (!files.length) return updates
  try {
    const { plans, sheets } = await prepare(checked, files)
    const methods = []
    // Check all live declarations on both revisions before sending any values.
    for (const plan of plans) {
      await inspect(plan, false)
      const server = await inspect(plan, true)
      for (const { old, cases } of plan.methods) {
        const c = {
          ...old.contract,
          server,
          sourceDigest: plan.after.sourceDigest,
          training: cases.length - 1,
        }
        const fresh = learned({ ...old, contract: c })
        if (!same(checked.grants.authorize([fresh], [old.name]), [fresh]))
          throw new Refusal('SCOPE')
        methods.push({ plan, old, cases, c, fresh })
      }
    }
    await unchanged(sheets)
    for (const { plan, old, cases, c, fresh } of methods) {
      for (const held of [false, true]) {
        await exercise(plan.before, old.contract, cases, held)
        await exercise(plan.after, c, cases, held)
      }
      updates.set(old.evidence.fingerprint, fresh)
    }
    for (const { before, after } of plans) {
      await bytes(before)
      await bytes(after)
    }
    await unchanged(sheets)
    receipts.set(checked, sheets)
    return updates
  } catch (e) {
    throw e instanceof Refusal ? e : new Refusal('SCOPE')
  }
}
