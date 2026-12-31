import type { z } from 'zod'
import type { workflowDefinition } from '../workflows/index.js'

type Step = z.infer<typeof workflowDefinition>['steps'][number]

// Keep the old wire format unless the project opts into repeated operations.
// A numbered invocation cannot collide with another tool's name: the entire
// graph uses invocation IDs, including for tools called only once.
export function invocationId(tool: string, index: number, uses: number) {
  return uses === 1 ? tool : 'call' + (index + 1)
}

// "from" is a restriction on a declared producer field, independent of how
// many times that producer is used. It is never a reference to a future step.
export function producer(ref: string, steps: Step[]) {
  const [id, field] = ref.split('.')
  if (id === 'input') return ref
  const source = steps.find((s) => s.id === id)
  if (!source) throw new Error('GENERATE_INVALID_FLOW')
  return source.tool + '.' + field
}

// Compare expression structure, never observed sample values. Intern nodes
// within this search so a diamond with many shared references cannot cause
// exponential expansion. Two calls of the same operation on distinct wires
// remain distinct even if the sampled values agree.
export function structuralKey() {
  const terms = new Map<string, number>()
  return (steps: Step[]) => {
    const identities = new Map<string, number>()
    for (const { id, tool, args } of steps) {
      const bindings = Object.keys(args)
        .sort()
        .map((name) => {
          const ref = args[name]!
          if (typeof ref !== 'string') return [name, 'constant', ref.constant]
          const [source, field] = ref.split('.')
          if (source === 'input') return [name, 'input', field]
          const node = identities.get(source!)
          if (node === undefined) throw new Error('GENERATE_INVALID_FLOW')
          return [name, node, field]
        })
      const key = JSON.stringify([tool, bindings])
      if (!terms.has(key)) terms.set(key, terms.size)
      identities.set(id, terms.get(key)!)
    }
    const unique = new Set(identities.values())
    // A second identical read adds no new wire to a pure expression.
    if (unique.size !== steps.length) return undefined
    return [...unique].sort((a, b) => a - b).join(',')
  }
}
