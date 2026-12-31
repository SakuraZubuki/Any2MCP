import { isDeepStrictEqual } from 'node:util'

type Action = {
  name: string
  description: string
  mutates: boolean
  inputSchema: Record<string, unknown>
}
type Snapshot = { identity: Record<string, unknown>; actions: Action[] }

function index(actions: Action[]) {
  const tools = new Map<string, Action>()
  for (const action of actions) {
    if (action.name === 'native_read') continue
    if (tools.has(action.name)) throw Error('LIVE_NATIVE_DUPLICATE')
    tools.set(action.name, action)
  }
  return tools
}

function present(value: unknown) {
  return typeof value === 'string' && value.trim().length > 0
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function witness({ witnesses }: Snapshot['identity'], name: string) {
  if (!record(witnesses) || !Object.hasOwn(witnesses, name)) return
  const item = witnesses[name]
  if (record(item) && Object.keys(item).length) return item
}

// A package-level digest cannot attest to the behavior of a particular tool.
// Legacy manifests have aggregate evidence only. Never infer a per-tool trial
// from it, and never include witness contents in the review report.
export function compareNative(before: Snapshot, after: Snapshot) {
  const a = before.identity
  const b = after.identity
  const sameApplication = present(a.bundle) && a.bundle === b.bundle
  const risks: string[] = []
  const added: string[] = []
  const removed: string[] = []
  const unchanged: string[] = []
  const changed: { name: string; reasons: string[] }[] = []
  const report = {
    sameApplication,
    versionChanged: false,
    sourceChanged: false,
    reviewRequired: true,
    risks,
    added,
    removed,
    unchanged,
    changed,
  }
  if (!sameApplication) {
    risks.push('bundle')
    return report
  }
  if (!present(a.version) || !present(b.version)) risks.push('versionMissing')
  else if (a.version !== b.version) {
    report.versionChanged = true
    risks.push('version')
  }
  if (!present(a.sourceDigest) || !present(b.sourceDigest)) risks.push('sourceDigestMissing')
  else if (a.sourceDigest !== b.sourceDigest) {
    report.sourceChanged = true
    risks.push('sourceDigest')
  }

  const previous = index(before.actions)
  const current = index(after.actions)
  for (const name of [...new Set([...previous.keys(), ...current.keys()])].sort()) {
    const left = previous.get(name)
    const right = current.get(name)
    if (!left) added.push(name)
    else if (!right) removed.push(name)
    else {
      const reasons: string[] = []
      if (!present(a.provider) || a.provider !== b.provider) reasons.push('provider')
      if (left.description !== right.description) reasons.push('description')
      if (!isDeepStrictEqual(left.inputSchema, right.inputSchema)) reasons.push('inputSchema')
      if (left.mutates !== right.mutates) reasons.push('mutates')
      if (![a, b].every((id) => Array.isArray(id.verified) && id.verified.includes(name)))
        reasons.push('unverified')
      const prior = witness(a, name)
      const trial = witness(b, name)
      if (!prior || !trial) reasons.push('witnessMissing')
      else if (!isDeepStrictEqual(prior, trial)) reasons.push('witness')
      if (reasons.length) changed.push({ name, reasons })
      else unchanged.push(name)
    }
  }
  report.reviewRequired = !!(risks.length || added.length || removed.length || changed.length)
  return report
}
