type Binary = { op: '+' | '-' | '*' | '/'; left: Relation; right: Relation }
export type Relation = { arg: string } | Binary

function numbers(input: Record<string, string>) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return
  const keys = Object.keys(input)
  if (keys.length < 2 || keys.length > 3) return
  const values = new Map<string, bigint>()
  for (const key of keys) {
    const value = input[key]
    if (!key || typeof value !== 'string' || !/^(?:0|[1-9][0-9]{0,5})$/.test(value)) return
    values.set(key, BigInt(value))
  }
  return values
}

function combine(left: Relation, right: Relation): Binary[] {
  return [
    { op: '+', left, right },
    { op: '*', left, right },
    { op: '-', left, right },
    { op: '-', left: right, right: left },
    { op: '/', left, right },
    { op: '/', left: right, right: left },
  ]
}

function* candidates(names: string[]) {
  const args = names.map((arg) => ({ arg }))
  if (args.length === 2) {
    yield* combine(args[0]!, args[1]!)
    return
  }
  for (const single of args) {
    const pair = args.filter((arg) => arg !== single)
    for (const inner of combine(pair[0]!, pair[1]!)) {
      for (const outer of combine(inner, single)) {
        // Every signed sum of three arguments has two terms of the same sign.
        // Group those terms with +, and use just one order for a+b+c and a*b*c.
        if (inner.op === '-' && (outer.op === '+' || outer.op === '-')) continue
        if (inner.op === outer.op && (inner.op === '+' || inner.op === '*') && single !== args[2])
          continue
        // Exact (a/b)/c has the same domain as a/(b*c). In contrast, (a/b)*c
        // and (a*c)/b need not both be defined, so keep those candidates distinct.
        if (inner.op === '/' && outer.op === '/' && outer.left === inner) continue
        yield outer
      }
    }
  }
}

function agrees(relation: Relation, values: Map<string, bigint>, observed: string) {
  const unused = new Set(values.keys())
  function evaluate(node: Relation, depth: number): bigint | undefined {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return
    if ('arg' in node) {
      if (Object.keys(node).length !== 1 || !Object.hasOwn(node, 'arg') || !unused.delete(node.arg))
        return
      return values.get(node.arg)
    }
    if (
      depth >= 2 ||
      Object.keys(node).length !== 3 ||
      !['op', 'left', 'right'].every((k) => Object.hasOwn(node, k))
    )
      return
    const a = evaluate(node.left, depth + 1)
    const b = evaluate(node.right, depth + 1)
    if (a === undefined || b === undefined) return
    switch (node.op) {
      case '+':
        return a + b
      case '-':
        return a - b
      case '*':
        return a * b
      case '/':
        return b !== 0n && a % b === 0n ? a / b : undefined
    }
  }
  const value = evaluate(relation, 0)
  return (
    value !== undefined &&
    unused.size === 0 &&
    (observed === String(value) || (value < 0n && observed === '−' + String(-value)))
  )
}

// A postcondition on independently observed output. No demonstration values
// or computed answers are stored in the relation or exposed to the caller.
export function inferRelation(
  training: { input: Record<string, string>; output: string }[],
): Relation | undefined {
  if (!Array.isArray(training) || training.length < 2) return
  const rows: { values: Map<string, bigint>; output: string }[] = []
  for (const row of training) {
    const values = numbers(row?.input)
    if (!values || typeof row.output !== 'string') return
    rows.push({ values, output: row.output })
  }
  const names = [...rows[0]!.values.keys()].sort()
  if (rows.some(({ values }) => values.size !== names.length || names.some((k) => !values.has(k))))
    return
  const vectors = rows.map(({ values }) => names.map((k) => values.get(k)).join(','))
  if (new Set(vectors).size !== rows.length) return
  if (names.some((k) => new Set(rows.map(({ values }) => values.get(k))).size < 2)) return
  let found: Relation | undefined
  for (const candidate of candidates(names)) {
    if (!rows.every(({ values, output }) => agrees(candidate, values, output))) continue
    if (found) return
    found = candidate
  }
  return found
}

export function matchesRelation(
  relation: Relation,
  input: Record<string, string>,
  observed: string,
): boolean {
  const values = numbers(input)
  return values !== undefined && agrees(relation, values, observed)
}
