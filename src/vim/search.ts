import { createHash } from 'node:crypto'
import { commands, type Command, type Environment } from './engine.js'

type Route = { command: Command; second?: Command }
type Pair = { input: string; output: string }
const evaluationLimit = 384

// These are constant public probe data, independent of the user's examples.
// Bind the ordered actions and both observed stages to the same digest.
const fixture = '  Blue  \ncloud\n BLUE  \nCloud\n  Blue  \nX-11  \nX-2  \n中文 Z\n'
export async function witness(app: Environment, command: Command, second: Command) {
  const middle = await app.apply(command, fixture)
  const output = await app.apply(second, middle)
  return createHash('sha256')
    .update(JSON.stringify([command, second, fixture, middle, output]))
    .digest('hex')
}

export async function replay(app: Environment, route: Route, input: string) {
  const middle = await app.apply(route.command, input)
  if (!route.second) return middle
  if (!middle.length) throw new Error('VIM_EMPTY_INTERMEDIATE')
  return app.apply(route.second, middle)
}

export async function search(app: Environment, training: Pair[], maxSteps: number) {
  if (maxSteps !== 1 && maxSteps !== 2) throw new Error('VIM_STEPS')
  const active = commands.filter((_, i) => app.available[i])
  // Keep a result for a particular action and input only for this learning
  // session. Distinct paths remain distinct even when sharing an evaluation.
  const cache = new Map<string, string | null>()
  async function evaluate(command: Command, input: string) {
    const key = command + '\0' + input
    const hit = cache.get(key)
    if (hit !== undefined) return hit
    if (cache.size >= evaluationLimit) throw new Error('VIM_SEARCH_LIMIT')
    let result: string | null
    try {
      result = await app.apply(command, input)
    } catch (e) {
      if (!(e instanceof Error) || e.message !== 'VIM_OUTPUT') throw e
      result = null
    }
    cache.set(key, result)
    return result
  }

  let candidates = 0
  for (let steps = 1; steps <= maxSteps; steps++) {
    let routes: Route[] =
      steps === 1
        ? active.map((command) => ({ command }))
        : active.flatMap((command) => active.map((second) => ({ command, second })))
    candidates += routes.length
    for (const { input, output } of training) {
      const kept: Route[] = []
      for (const route of routes) {
        const first = await evaluate(route.command, input)
        if (first === null || (route.second && !first.length)) continue
        const observed = route.second ? await evaluate(route.second, first) : first
        if (observed === output) kept.push(route)
      }
      routes = kept
      if (!routes.length) break
    }
    if (routes.length > 1) throw new Error('VIM_AMBIGUOUS')
    if (routes.length === 1) return { ...routes[0]!, candidates }
  }
  throw new Error('VIM_NO_MATCH')
}
