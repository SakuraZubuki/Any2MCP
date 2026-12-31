type Sample = { input: string; output: string }
type Task =
  | { mode: 'learn'; training: Sample[]; holdout: string }
  | {
      mode: 'run'
      index: number
      second: number
      available: boolean[]
      witnessDigest: string
      input: string
    }

// This self-contained function is serialized into the opt-in extension test.
// It has no access to paths, configuration or editor APIs beyond perform().
export async function evaluateSequence(
  perform: (index: number, input: string) => Promise<string>,
  available: boolean[],
  task: Task,
  digest: (source: string) => string,
) {
  const width = available.length
  const valid = (s: string) =>
    s.length <= 4096 && !/[\r\0]/.test(s) && Buffer.from(s).toString() === s
  const probe = 'wireLengthMm\nBLUE_Lake\nwireLengthMm\nBlue lake\nblue lake\nN-3\nN-1'
  async function replay(first: number, second: number, input: string) {
    const middle = await perform(first, input)
    if (!middle.length || !valid(middle)) throw Error('EDITOR_INTERMEDIATE')
    const result = await perform(second, middle)
    if (!valid(result)) throw Error('EDITOR_OUTPUT')
    return { middle, result }
  }
  async function witness(first: number, second: number) {
    const { middle, result } = await replay(first, second, probe)
    return digest(JSON.stringify([first, second, probe, middle, result]))
  }
  if (task.mode === 'run') {
    const { index, second } = task
    if (
      !available[index] ||
      !available[second] ||
      JSON.stringify(available) !== JSON.stringify(task.available)
    )
      return { error: 'EDITOR_CHANGED' }
    const witnessDigest = await witness(index, second)
    if (witnessDigest !== task.witnessDigest) return { error: 'EDITOR_WITNESS_CHANGED' }
    const { result } = await replay(index, second, task.input)
    return { available, index, second, witnessDigest, result }
  }
  if (task.mode !== 'learn') throw Error()
  // Cache actual editor observations for training only. Distinct paths
  // remain distinct even if the intermediate strings happen to coincide.
  const cache = new Map<string, string | null>()
  async function evaluate(index: number, input: string) {
    const key = index + '\0' + input
    const observed = cache.get(key)
    if (observed !== undefined) return observed
    if (cache.size >= 384) throw Error('EDITOR_SEARCH_LIMIT')
    const output = await perform(index, input)
    const value = valid(output) ? output : null
    cache.set(key, value)
    return value
  }

  const active = available.flatMap((ok, i) => (ok ? [i] : []))
  let singles = active
  const rounds: number[][] = []
  for (const pair of task.training) {
    const kept: number[] = []
    for (const index of singles)
      if ((await evaluate(index, pair.input)) === pair.output) kept.push(index)
    rounds.push(kept)
    singles = kept
    if (!singles.length) break
  }
  if (singles.length > 1) return { error: 'EDITOR_AMBIGUOUS' }
  if (singles.length) {
    const index = singles[0]!
    return { available, index, rounds, result: await perform(index, task.holdout) }
  }
  let pairs = active.flatMap((a) => active.map((b) => a * width + b))
  const chainRounds: number[][] = []
  for (const pair of task.training) {
    const kept: number[] = []
    for (const id of pairs) {
      const middle = await evaluate(Math.floor(id / width), pair.input)
      if (middle && (await evaluate(id % width, middle)) === pair.output) kept.push(id)
    }
    chainRounds.push(kept)
    pairs = kept
    if (!pairs.length) return { error: 'EDITOR_NO_MATCH' }
  }
  if (pairs.length !== 1) return { error: 'EDITOR_AMBIGUOUS' }
  const index = Math.floor(pairs[0]! / width),
    second = pairs[0]! % width
  // Never reuse a training result on the independent holdout.
  const { result } = await replay(index, second, task.holdout)
  const witnessDigest = await witness(index, second)
  return { available, index, second, rounds, chainRounds, witnessDigest, result }
}
