import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { peerContract, PeerError, safeName, validate, type PeerContract } from './contract.js'
import { checkSource, snapshot, type PeerSource } from './source.js'
import { withPeer } from './session.js'
export { peerContract, isPeerIdentity, describePeer, type PeerContract } from './contract.js'
export { loadPeerSources, type PeerSource } from './source.js'

export async function discoverPeer(file: string) {
  const { data, source } = await snapshot(file)
  const catalog = await withPeer(data, (peer) => peer.catalog())
  await checkSource(source)
  return { sourceDigest: source.sourceDigest, ...catalog }
}
const samples = z
  .array(z.strictObject({ input: z.unknown(), output: z.unknown() }))
  .min(3)
  .max(12)
export async function learnPeer(file: string, operation: string, name: string, examples: unknown) {
  if (!safeName.safeParse(name).success || !safeName.safeParse(operation).success)
    throw new PeerError('NAME')
  const parsed = samples.safeParse(examples)
  if (!parsed.success) throw new PeerError('EXAMPLES')
  const { source, data } = await snapshot(file)
  const { contract, heldOut } = await withPeer(data, async (peer) => {
    const item = await peer.select(operation)
    const rows = parsed.data.map((row) => ({
      input: validate(row.input, item.inputs, 'EXAMPLES'),
      output: validate(row.output, item.outputs, 'EXAMPLES'),
    }))
    const training = rows.slice(0, -1)
    if (
      new Set(rows.map((r) => JSON.stringify(r.input))).size !== rows.length ||
      new Set(training.map((r) => JSON.stringify(r.output))).size < 2
    )
      throw new PeerError('EXAMPLES')
    for (const row of training) {
      const actual = await peer.invoke(item, row.input)
      if (!isDeepStrictEqual(actual, row.output)) throw new PeerError('TRAINING_FAILED')
    }
    const contract = peerContract.parse({
      provider: 'peer',
      name,
      sourceDigest: source.sourceDigest,
      ...item,
      training: training.length,
      heldOut: 1,
    })
    return { contract, heldOut: rows.at(-1)! }
  })
  // The last input goes to a fresh process only after the training checks.
  const checked = await withPeer(await checkSource(source), (peer) =>
    peer.invoke(contract, heldOut.input),
  )
  if (!isDeepStrictEqual(checked, heldOut.output)) throw new PeerError('HOLDOUT_FAILED')
  await checkSource(source)
  return { name, path: '/' + name, contract }
}
export async function runPeer(
  contract: PeerContract,
  input: Record<string, string>,
  sources: ReadonlyMap<string, PeerSource>,
): Promise<Record<string, string>> {
  const { ExecutionFailure } = await import('../browser.js')
  try {
    const parsed = peerContract.safeParse(contract)
    if (!parsed.success) throw new PeerError('CONTRACT')
    const c = parsed.data
    const grant = sources.get(c.sourceDigest)
    if (!grant || grant.sourceDigest !== c.sourceDigest) throw new PeerError('NOT_APPROVED')
    const args = validate(input, c.inputs, 'INPUT')
    const result = await withPeer(await checkSource(grant), (peer) => peer.invoke(c, args))
    await checkSource(grant)
    return result
  } catch (e) {
    throw new ExecutionFailure(e instanceof PeerError ? e.message : 'PEER_FAILED')
  }
}
