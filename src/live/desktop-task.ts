import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { ensureDesktop as check, type DesktopControl, type DesktopView } from './desktop-host.js'
import { hash, taskOutput, taskString, type DesktopLesson } from './local.js'
import { expandTrace, inferTrace, type Trace } from './desktop-trace.js'
import { inferRelation, matchesRelation } from './desktop-relation.js'
import type { LiveApp } from './types.js'

export type TaskBinding = {
  start: DesktopView
  actions: string[]
  next: () => Promise<DesktopView>
  close: () => Promise<void>
  read: () => Promise<DesktopView>
  locate: (view: DesktopView, index: number) => DesktopControl | undefined
  perform: (
    view: DesktopView,
    target: DesktopControl,
    value?: string | number,
  ) => Promise<{ after: DesktopView; applied: boolean }>
  readings: (view: DesktopView) => Record<string, string>
}
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const trial = z.strictObject({
  states: z.array(digest).min(2).max(25),
  matches: z.array(z.string().min(1).max(80)).min(1).max(244),
  output: digest,
})
type Trial = z.infer<typeof trial>
const stamp = (view: DesktopView) => hash(JSON.stringify(view))
const decimal = /^-?(?:0|[1-9][0-9]{0,9})(?:\.[0-9]{1,6})?$/
const title = (c: DesktopControl) => [...(c.groups ?? []), c.label].join(' › ')

function compile(b: TaskBinding, lesson: DesktopLesson) {
  const controls = b.actions.map((name, i) => {
    const c = b.locate(b.start, i)
    check(c, 'TASK_SCOPE')
    return { name, kind: c.kind, label: c.label, title: title(c), spec: c }
  })
  const training: Trace[] = lesson.training.map((row) => ({
    ...row,
    steps: row.steps.map((step) => {
      const id = typeof step === 'string' ? step : step.tool
      const matched = controls.filter((c) => c.name === id || c.title === id)
      check(matched.length === 1, 'TASK_SCOPE')
      const tool = matched[0]!.name
      return typeof step === 'string' ? { tool } : { tool, value: step.value }
    }),
  }))
  const samples = [...training, ...lesson.heldOut]
  const vectors = samples.map((row) =>
    JSON.stringify(Object.entries(row.input).sort(([a], [b]) => (a < b ? -1 : 1))),
  )
  check(
    new Set(vectors).size === vectors.length && new Set(training.map((r) => r.output)).size > 1,
    'TASK_EXAMPLES',
  )
  const plan = inferTrace(training, controls)
  const used = new Set(training.flatMap((t) => t.steps.map((s) => s.tool)))
  check(
    controls.every((c) => used.has(c.name)),
    'TASK_SCOPE',
  )
  const relation = inferRelation(training)
  check(relation || lesson.repeat, 'TASK_CHECK')
  const digits = Object.keys(plan.digits).sort().join('')
  const inputSchema: Record<string, z.ZodString> = {}
  for (const key of Object.keys(training[0]!.input)) {
    const steps = plan.steps.filter((s) => s.kind !== 'fixed' && s.input === key)
    let field = taskString
    if (steps.some((s) => s.kind === 'keys'))
      field = field.max(6).regex(new RegExp('^[' + digits + ']+$'))
    if (relation) field = field.max(6).regex(/^(?:0|[1-9][0-9]*)$/)
    const limits: string[] = []
    for (const s of steps) {
      if (s.kind !== 'value') continue
      const control = controls.find((c) => c.name === s.tool)!
      if (control.kind === 'range') {
        field = field.max(19).regex(decimal)
        limits.push(control.spec.min + ' to ' + control.spec.max)
      }
      if (control.kind === 'text') field = field.regex(/^[^\p{Cc}\u2028\u2029]+$/u)
    }
    inputSchema[key] = limits.length
      ? field.describe('Decimal string within ' + [...new Set(limits)].join(' and '))
      : field
  }
  const schema = z.strictObject(inputSchema)
  function prepare(raw: unknown) {
    const args = schema.safeParse(raw)
    check(args.success, 'TASK_INPUT')
    const steps = expandTrace(plan, args.data)
    return {
      input: args.data,
      steps,
      actions: steps.map(({ tool, value }) => {
        const i = b.actions.indexOf(tool)
        const spec = controls[i]?.spec
        check(spec, 'TASK_SCOPE')
        if (spec.kind !== 'range') return { i, value }
        const n = Number(value)
        check(
          value !== undefined &&
            String(n) === value &&
            Number.isFinite(n) &&
            n >= spec.min! &&
            n <= spec.max!,
          'TASK_INPUT',
        )
        return { i, value: n }
      }),
    }
  }
  // Validate all bindings and the unseen challenge before dispatch. A failed
  // challenge cannot select a different plan or switch to a weaker check.
  const tests = samples.map((row, i) => {
    const prepared = prepare(row.input)
    if (i < training.length) check(same(prepared.steps, training[i]!.steps), 'TASK_TRACE')
    if (relation) check(matchesRelation(relation, row.input, row.output), 'TASK_RELATION')
    return { prepared, output: row.output }
  })
  return { plan, relation, inputSchema, prepare, tests }
}

export async function learnDesktopTask(
  b: TaskBinding,
  lesson: DesktopLesson,
  expected?: Record<string, unknown>,
): Promise<LiveApp> {
  const { plan, relation, inputSchema, prepare, tests } = compile(b, lesson)
  const initial = stamp(b.start)
  const name = 'desktop_task_' + lesson.name
  let fresh = true
  async function replay(prepared: ReturnType<typeof prepare>) {
    let view = fresh ? await b.read() : await b.next()
    fresh = false
    check(stamp(view) === initial, 'TASK_RESET')
    const states = [initial]
    for (const { i, value } of prepared.actions) {
      const target = b.locate(view, i)
      check(target && !target.disabled, 'TASK_CHANGED')
      const { after } = await b.perform(view, target, value)
      // A push can change internal state without immediately changing a
      // display. Never retry it. Every field assignment needs exact readback.
      if (value !== undefined) {
        const observed = b.locate(after, i)?.value
        check(
          typeof value === 'number'
            ? typeof observed === 'string' &&
                observed.trim().length > 0 &&
                Number(observed) === value
            : observed === value,
          'TASK_VALUE',
        )
      }
      view = after
      states.push(stamp(view))
    }
    const independent = await b.read()
    check(same(view, independent), 'TASK_CHANGED')
    return { view: independent, states, readings: b.readings(independent) }
  }
  const proofs: Trial[][] = []
  const stored =
    expected &&
    z
      .object({ proofs: z.array(z.array(trial).length(2)).length(tests.length) })
      .safeParse(expected.task)
  if (expected) check(stored?.success, 'TASK_PROOF')
  let matches: string[] = []
  for (const [i, { prepared, output }] of tests.entries()) {
    // Resolve the output using training data alone. A holdout may confirm
    // one location, never disambiguate two equally plausible locations.
    if (i === lesson.training.length) check(matches.length === 1, 'TASK_AMBIGUOUS')
    const pair: Trial[] = []
    for (let j = 0; j < 2; j++) {
      let proof: Trial
      if (stored) {
        const saved = stored.data?.proofs[i]?.[j]
        check(
          saved &&
            saved.states[0] === initial &&
            saved.states.length === prepared.steps.length + 1 &&
            saved.output === hash(output),
          'TASK_PROOF',
        )
        proof = saved
      } else {
        const { states, readings } = await replay(prepared)
        const channels = Object.keys(readings)
          .filter((k) => readings[k] === output)
          .sort()
        check(channels.length, 'TASK_OUTPUT')
        proof = { states, matches: channels, output: hash(output) }
      }
      check(!j || same(pair[0], proof), 'TASK_REPEAT')
      pair.push(proof)
    }
    proofs.push(pair)
    const channels = pair[0]!.matches
    if (!i) matches = channels
    else matches = matches.filter((k) => channels.includes(k))
    check(matches.length, 'TASK_OUTPUT')
  }
  const channel = matches[0]!
  const identity = {
    task: { name, plan, channel, verification: relation ? { relation } : { repeat: true }, proofs },
  }
  if (expected) check(same(expected.task, identity.task), 'TASK_PROOF')
  else {
    check(stamp(await b.next()) === initial, 'TASK_RESET')
    fresh = true
  }
  let challenge = !!expected && !relation
  let busy = false,
    closed = false
  let last: { text: string; state: string } | undefined
  async function close() {
    if (closed) return
    closed = true
    last = undefined
    await b.close()
  }
  function result(view: DesktopView) {
    check(stamp(view) === (last?.state ?? initial), 'TASK_CHANGED')
    const text = last ? b.readings(view)[channel] : ''
    check(typeof text === 'string' && text === (last?.text ?? ''), 'TASK_CHANGED')
    return {
      title: view.title,
      text,
      controls: [
        { kind: 'result', label: channel, value: text },
        { kind: 'operation', label: lesson.name, tool: name },
      ],
      ...(last
        ? {
            document: {
              uri: 'live://session/export/txt',
              bytes: Buffer.byteLength(text),
              sha256: hash(text),
            },
          }
        : {}),
    }
  }
  async function run(prepared?: ReturnType<typeof prepare>) {
    check(!busy && !closed, 'SESSION')
    busy = true
    try {
      if (!prepared) return result(await b.read())
      last = undefined
      // Two matching runs can both be wrong after a software change. Recheck
      // a known answer once on the first authorized write of a new session.
      if (challenge) {
        const i = lesson.training.length
        const test = tests[i]!
        const observed = await replay(test.prepared)
        check(
          observed.readings[channel] === test.output &&
            same(observed.states, proofs[i]![0]!.states),
          'TASK_CHALLENGE',
        )
        challenge = false
      }
      const first = await replay(prepared)
      const text = first.readings[channel]
      check(typeof text === 'string' && taskOutput.safeParse(text).success, 'TASK_OUTPUT')
      let final = first
      if (relation) check(matchesRelation(relation, prepared.input, text), 'TASK_RESULT')
      else {
        const known = tests.find((t) => same(t.prepared.input, prepared.input))
        check(!known || text === known.output, 'TASK_RESULT')
        // Explicitly allowed for repeatable demonstrations only. Use an
        // independent process, not a reset button or the previous window.
        final = await replay(prepared)
        check(final.readings[channel] === text && same(first.states, final.states), 'TASK_REPEAT')
      }
      last = { text, state: stamp(final.view) }
      return {
        ...result(final.view),
        applied: true,
        states: final.states,
        verification: relation ? 'integer' : 'repeat',
      }
    } catch (e) {
      await close()
      throw e
    } finally {
      busy = false
    }
  }
  return {
    identity,
    close,
    exports: [
      {
        extension: 'txt',
        mediaType: 'text/plain',
        read: () => {
          check(last && !closed && !busy, 'TASK_MISSING')
          return Buffer.from(last.text, 'utf8')
        },
      },
    ],
    tools: [
      {
        name: 'desktop_read',
        description: 'Read the last checked visible result in the current application session.',
        mutates: false,
        inputSchema: {},
        run: async (args) => {
          check(!Object.keys(args).length, 'INPUT')
          return run()
        },
      },
      {
        name,
        description:
          'Run ' +
          lesson.name.replaceAll('_', ' ') +
          ' in the desktop application. Supply exact strings. Returns the observed result as text. ' +
          (relation
            ? 'Checks the learned integer relation.'
            : 'Checks a held-out example on first use, then requires agreement in two fresh instances.'),
        mutates: true,
        inputSchema,
        run: async (args) => run(prepare(args)),
      },
    ],
  }
}
