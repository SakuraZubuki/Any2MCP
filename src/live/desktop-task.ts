import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { ensureDesktop as check, type DesktopControl, type DesktopView } from './desktop-host.js'
import {
  desktopLesson,
  hash,
  taskOutput,
  taskString,
  type DesktopLesson,
  type DesktopTask,
} from './local.js'
import { expandTrace, inferTrace, stepInputs, type Plan, type Trace } from './desktop-trace.js'
import { inferRelation, matchesRelation, type Relation } from './desktop-relation.js'
import { equationDisplay, equationResult } from './desktop-keypad.js'
import { findTask } from './desktop-task-search.js'
import type { Candidate } from './desktop.js'
import type { Operation } from './desktop-operations.js'
import type { LiveApp } from './types.js'

export type TaskBinding = {
  start: DesktopView
  actions: string[]
  finish?: string
  next: () => Promise<DesktopView>
  close: () => Promise<void>
  read: () => Promise<DesktopView>
  locate: (view: DesktopView, index: number) => DesktopControl | undefined
  perform: (
    view: DesktopView,
    target: DesktopControl,
    value?: string | number | boolean,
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
const integer = /^(?:0|-?[1-9][0-9]{0,9})$/
const decimal = /^-?(?:0|[1-9][0-9]{0,9})(?:\.[0-9]{1,6})?$/
function taskControl(name: string, spec: Candidate['control']) {
  const { kind, label, groups } = spec
  return { name, kind, label, title: [...(groups ?? []), label].join(' › '), spec }
}
type Controls = ReturnType<typeof taskControl>[]
type Context = { b?: TaskBinding; controls: Controls; initial: string; finish?: string }
function sessionContext(b: TaskBinding): Context {
  const controls = b.actions.map((name, i) => {
    const c = b.locate(b.start, i)
    check(c, 'TASK_SCOPE')
    return taskControl(name, c)
  })
  return { b, controls, initial: stamp(b.start), finish: b.finish }
}
function tracePlan(controls: Controls, lesson: DesktopLesson) {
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
  const plan = inferTrace(training, controls)
  const used = new Set(training.flatMap((t) => t.steps.map((s) => s.tool)))
  check(
    controls.every((c) => used.has(c.name)),
    'TASK_SCOPE',
  )
  return { plan, training }
}

export function validateTaskExamples(lesson: DesktopTask) {
  const { training, heldOut } = lesson
  if ('integerRange' in lesson)
    check(
      !('discover' in lesson) &&
        desktopLesson.shape.integerRange.safeParse(lesson.integerRange).success,
      'TASK_INPUT',
    )
  const keys = Object.keys(training[0]!.input).sort()
  const vectors = [...training, ...heldOut].map(({ input }) => {
    check(same(Object.keys(input).sort(), keys), 'TASK_INPUT')
    return JSON.stringify(keys.map((k) => input[k]))
  })
  check(
    new Set(vectors).size === vectors.length && new Set(training.map((r) => r.output)).size > 1,
    'TASK_EXAMPLES',
  )
  for (const k of keys) {
    check(new Set(training.map((r) => r.input[k])).size > 1, 'TASK_EXAMPLES')
    if ('discover' in lesson) check(!training.every((r) => r.input[k] === r.output), 'TASK_ECHO')
  }
  const relation = inferRelation(training)
  check(relation || lesson.repeat, 'TASK_CHECK')
  return relation
}

function compile(
  controls: Controls,
  plan: Plan,
  relation: Relation | undefined,
  lesson: DesktopTask,
  argumentPattern?: RegExp,
) {
  const integerRange = 'discover' in lesson ? undefined : lesson.integerRange
  const names = controls.map((c) => c.name)
  const digits = Object.keys(plan.digits).sort().join('')
  const inputSchema: Record<string, z.ZodString> = {}
  for (const key of new Set(plan.steps.flatMap(stepInputs))) {
    const steps = plan.steps.filter((s) => stepInputs(s).includes(key))
    let field = taskString
    if (steps.some((s) => s.kind === 'keys'))
      field = field.max(6).regex(new RegExp('^[' + digits + ']+$'))
    if (relation) field = field.max(6).regex(/^(?:0|[1-9][0-9]*)$/)
    const limits: string[] = []
    // A whole-number demonstration cannot prove that a slider accepts fractions.
    const integral =
      lesson.training.every((row) => integer.test(row.input[key]!)) &&
      steps.some((s) => {
        if (s.kind !== 'value') return false
        const spec = controls.find((c) => c.name === s.tool)?.spec
        return spec?.kind === 'range' && Number.isInteger(spec.min) && Number.isInteger(spec.max)
      })
    for (const s of steps) {
      if (s.kind !== 'value' && s.kind !== 'template') continue
      const control = controls.find((c) => c.name === s.tool)!
      if (control.kind === 'range') {
        field = field.max(19).regex(integral ? integer : decimal)
        limits.push(control.spec.min + ' to ' + control.spec.max)
      }
      if (control.kind === 'text' || s.kind === 'template')
        field = field.regex(/^[^\p{Cc}\u2028\u2029]+$/u)
    }
    if (argumentPattern) field = field.regex(argumentPattern)
    if (integerRange) {
      const { min, max } = integerRange
      field = field
        .regex(/^(?:0|-?[1-9][0-9]{0,15})$/)
        .refine((s) => Number(s) >= min && Number(s) <= max)
      limits.push(min + ' to ' + max)
    }
    inputSchema[key] = limits.length
      ? field.describe(
          (integral || integerRange ? 'Integer' : 'Decimal') +
            ' string within ' +
            [...new Set(limits)].join(' and ') +
            (integerRange ? ' inclusive. No leading zeros, + or -0.' : ''),
        )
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
        const i = names.indexOf(tool)
        const spec = controls[i]?.spec
        check(spec, 'TASK_SCOPE')
        if (spec.kind === 'text')
          check(value !== undefined && /^[^\p{Cc}\u2028\u2029]+$/u.test(value), 'TASK_INPUT')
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
  return { inputSchema, prepare, integerRange }
}
type Prepared = ReturnType<ReturnType<typeof compile>['prepare']>

function checkExamples(
  lesson: DesktopTask,
  prepare: (raw: unknown) => Prepared,
  relation: Relation | undefined,
  trace?: ReturnType<typeof tracePlan>,
) {
  return [...lesson.training, ...lesson.heldOut].map(({ input, output }, i) => {
    const prepared = prepare(input)
    if (trace && i < trace.training.length)
      check(same(prepared.steps, trace.training[i]!.steps), 'TASK_TRACE')
    if (relation) check(matchesRelation(relation, input, output), 'TASK_RELATION')
    return { prepared, output }
  })
}

// Drafts are checked against the exact compiler used by the live service.
// No desktop binding exists at this stage. A path still needs real trials.
export function previewTrace(chosen: Candidate[], lesson: DesktopLesson) {
  const controls = chosen.map((c) => taskControl(c.name, c.control))
  const relation = validateTaskExamples(lesson)
  const trace = tracePlan(controls, lesson)
  const { prepare } = compile(controls, trace.plan, relation, lesson)
  const samples = checkExamples(lesson, prepare, relation, trace)
  return { plan: trace.plan, executions: samples.map((t) => t.prepared.steps) }
}

type Probe = { states: string[]; readings: Record<string, string>; disabled?: true }
async function calibrate(
  { b, controls, initial, finish }: Context,
  lesson: DesktopTask,
  expected?: Record<string, unknown>,
  operation?: Operation,
  probes?: Map<string, Probe>,
) {
  const relation = validateTaskExamples(lesson)
  const name = (operation ? 'desktop_' : 'desktop_task_') + lesson.name
  // The window used for catalog inspection can sit idle while a client
  // chooses a tool. Its first edit may behave differently even if it still
  // looks identical. Run every client task from a newly started process.
  const equation = b && operation && relation && finish && equationDisplay(b.start)
  let fresh = !expected
  async function replay(prepared: Prepared, exploring = false) {
    check(b, 'TASK_PROOF')
    let view = fresh ? await b.read() : await b.next()
    fresh = false
    check(stamp(view) === initial, 'TASK_RESET')
    const states = [initial]
    for (const { i, value } of prepared.actions) {
      const target = b.locate(view, i)
      if (exploring && target?.disabled)
        return { view, states, readings: {} as Record<string, string>, disabled: true as const }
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
    const readings: Record<string, string> = equation
      ? {
          equation: equationResult(
            b.start,
            independent,
            prepared.actions.map(({ i }) => controls[i]!.label).join(''),
          ),
        }
      : b.readings(independent)
    return { view: independent, states, readings }
  }
  const channels = (readings: Record<string, string>, output: string) =>
    Object.keys(readings)
      .filter((k) => readings[k] === output)
      .sort()
  const trace = 'discover' in lesson ? undefined : tracePlan(controls, lesson)
  const found = trace
    ? undefined
    : await findTask(
        controls,
        lesson.training,
        relation,
        initial,
        (candidate) => {
          const { prepare } = compile(controls, candidate, relation, lesson)
          // An out-of-range training assignment excludes that mapping before
          // any dispatch. Driver failures during an actual probe must propagate.
          try {
            return lesson.training.map(({ input, output }) => {
              const prepared = prepare(input)
              return {
                count: prepared.steps.length,
                run: async () => {
                  // The same concrete button trace can test several hypotheses.
                  // Only the first pass over synthetic training data is shared.
                  const key = probes && JSON.stringify(prepared.steps)
                  let observation = key ? probes?.get(key) : undefined
                  if (!observation) {
                    const { states, readings, disabled } = await replay(prepared, true)
                    observation = { states, readings, disabled }
                    if (key) probes!.set(key, observation)
                  }
                  const { states, readings, disabled } = observation
                  return disabled
                    ? { states, matches: [], disabled }
                    : { states, matches: channels(readings, output) }
                },
              }
            })
          } catch (e) {
            if (e instanceof Error && e.message === 'DESKTOP_TASK_INPUT') return undefined
            throw e
          }
        },
        expected,
        finish,
      )
  const plan = trace?.plan ?? found!.winner.plan
  const { inputSchema, prepare, integerRange } = compile(
    controls,
    plan,
    relation,
    lesson,
    operation?.argumentPattern,
  )
  // Only the single winning plan sees held-out inputs. A failed challenge
  // must never choose another plan or switch to weaker verification.
  const tests = checkExamples(lesson, prepare, relation, trace)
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
      const observation = found?.winner.trials[i]
      if (!j && observation) {
        proof = { ...observation, output: hash(output) }
      } else if (stored) {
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
        const matches = channels(readings, output)
        check(matches.length, 'TASK_OUTPUT')
        proof = { states, matches, output: hash(output) }
      }
      check(!j || same(pair[0], proof), 'TASK_REPEAT')
      pair.push(proof)
    }
    proofs.push(pair)
    const observed = pair[0]!.matches
    if (!i) matches = observed
    else matches = matches.filter((k) => observed.includes(k))
    check(matches.length, 'TASK_OUTPUT')
  }
  const channel = matches[0]!
  if (channel === 'equation')
    check(operation && relation && finish && (!b || equation), 'TASK_PROOF')
  else check(!equation, 'TASK_PROOF')
  const identity = {
    task: {
      name,
      plan,
      channel,
      ...(integerRange && { integerRange }),
      ...(found ? { search: found.search } : {}),
      verification: relation ? { relation } : { repeat: true, ...(operation ? { rgb: true } : {}) },
      proofs,
    },
  }
  if (expected) check(same(expected.task, identity.task), 'TASK_PROOF')
  else {
    check(b && stamp(await b.next()) === initial, 'TASK_RESET')
    fresh = !operation
  }
  let challenge = !!expected && !relation
  async function execute(prepared: Prepared) {
    // Two matching runs can both be wrong after a software change. Recheck
    // a known answer once on the first authorized write of a new session.
    if (challenge) {
      const i = lesson.training.length
      const test = tests[i]!
      const observed = await replay(test.prepared)
      check(
        observed.readings[channel] === test.output && same(observed.states, proofs[i]![0]!.states),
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
      if (operation) check(operation.reference(prepared.input) === text, 'TASK_RESULT')
      const known = tests.find((t) => same(t.prepared.input, prepared.input))
      check(!known || text === known.output, 'TASK_RESULT')
      // Explicitly allowed for repeatable demonstrations only. Use an
      // independent process, not a reset button or the previous window.
      final = await replay(prepared)
      check(final.readings[channel] === text && same(first.states, final.states), 'TASK_REPEAT')
    }
    return { text, final, verification: relation ? 'integer' : operation ? 'rgb' : 'repeat' }
  }
  return {
    proof: identity.task,
    inputSchema,
    label: lesson.name,
    description:
      operation?.description ??
      'Run ' +
        lesson.name.replaceAll('_', ' ') +
        ' in the desktop application. Supply exact strings. Returns the observed result as text. ' +
        (relation
          ? 'Checks the learned integer relation.'
          : 'Checks a held-out example on first use, then requires agreement in two fresh instances.'),
    prepare: (args: unknown) => {
      const prepared = prepare(args)
      if (operation) check(operation.reference(prepared.input) !== undefined, 'TASK_INPUT')
      return prepared
    },
    execute,
  }
}
type Calibrated = Awaited<ReturnType<typeof calibrate>>

export function taskReader() {
  return {
    name: 'desktop_read',
    description: 'Read the last checked visible result in the current application session.',
    mutates: false,
    inputSchema: {},
  }
}

function taskContract(task: Pick<SessionTask, 'proof' | 'description' | 'inputSchema'>) {
  return {
    name: task.proof.name,
    description: task.description,
    mutates: true,
    inputSchema: task.inputSchema,
  }
}

// Offline calibration receives only the reviewed controls and the sealed initial
// digest. No application binding or executable callback leaves this function.
export async function verifyTaskContract(
  chosen: Candidate[],
  initial: string,
  finish: string | undefined,
  lesson: DesktopTask,
  proof: unknown,
  operation?: Operation,
) {
  const controls = chosen.map(({ name, control }) => taskControl(name, control))
  const task = await calibrate({ controls, initial, finish }, lesson, { task: proof }, operation)
  return { contract: taskContract(task), proof: task.proof }
}

export async function learnDesktopTask(
  b: TaskBinding,
  lesson: DesktopTask,
  expected?: Record<string, unknown>,
) {
  const task = await calibrate(sessionContext(b), lesson, expected)
  return taskSession(b, [sessionTask(task)], { task: task.proof }, !!expected)
}

export async function calibrateOperations(
  b: TaskBinding,
  operations: Operation[],
  expected?: Record<string, unknown>,
) {
  check(operations.length >= 1 && operations.length <= 4, 'OPERATIONS_SCOPE')
  const previous = expected?.operations
  if (expected)
    check(Array.isArray(previous) && previous.length === operations.length, 'TASK_PROOF')
  const tasks: Calibrated[] = []
  const probes = !expected && operations.length > 1 ? new Map<string, Probe>() : undefined
  for (const [i, op] of operations.entries()) {
    const prior = Array.isArray(previous) ? { task: previous[i] } : undefined
    tasks.push(await calibrate(sessionContext(b), op.lesson, prior, op, probes))
  }
  probes?.clear()
  return { tasks: tasks.map(sessionTask), identity: { operations: tasks.map((t) => t.proof) } }
}

export async function learnOperations(
  b: TaskBinding,
  operations: Operation[],
  expected?: Record<string, unknown>,
) {
  const { tasks, identity } = await calibrateOperations(b, operations, expected)
  return taskSession(b, tasks, identity, !!expected)
}

// All tools for a single window share the last verified result, export and
// lifetime. Switching operations must not read a prior tool's cached output.
export type CheckedOperation<P> = {
  proof: { name: string; channel: string }
  direction?: 'increase' | 'decrease'
  label: string
  description: string
  inputSchema: Record<string, z.ZodType>
  prepare: (args: unknown) => P
  execute: (prepared: P) => Promise<{
    text: string
    final: { view: DesktopView; states: string[] }
    verification: string
  }>
}

// Validate before taking the session lock. Keep the prepared arguments in
// the same closure as their executor, including in heterogeneous batches.
export function sessionTask<P>({ prepare, execute, ...details }: CheckedOperation<P>) {
  return {
    ...details,
    prepare(args: unknown) {
      const prepared = prepare(args)
      return () => execute(prepared)
    },
  }
}
type SessionTask = ReturnType<typeof sessionTask>

export function taskSession(
  b: TaskBinding,
  tasks: SessionTask[],
  identity: Record<string, unknown>,
  reconnected: boolean,
): LiveApp {
  let busy = false,
    closed = false
  const initial = stamp(b.start)
  let last: { text: string; state: string; channel: string } | undefined
  async function close() {
    if (closed) return
    closed = true
    last = undefined
    await b.close()
  }
  function result(view: DesktopView) {
    check(stamp(view) === (last?.state ?? initial), 'TASK_CHANGED')
    const channel = last?.channel ?? tasks[0]!.proof.channel
    const text = last
      ? channel === 'equation'
        ? equationResult(b.start, view)
        : b.readings(view)[channel]
      : ''
    check(typeof text === 'string' && text === (last?.text ?? ''), 'TASK_CHANGED')
    return {
      title: view.title,
      text,
      controls: [
        { kind: 'result', label: channel, value: text },
        ...tasks.map(({ label, proof }) => ({ kind: 'operation', label, tool: proof.name })),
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
  async function run(request?: { channel: string; execute: ReturnType<SessionTask['prepare']> }) {
    check(!busy && !closed, 'SESSION')
    busy = true
    try {
      if (!request) return result(await b.read())
      if (reconnected && !last) check(stamp(await b.read()) === initial, 'TASK_RESET')
      last = undefined
      const { text, final, verification } = await request.execute()
      last = { text, state: stamp(final.view), channel: request.channel }
      return { ...result(final.view), applied: true, states: final.states, verification }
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
        ...taskReader(),
        run: async (args) => {
          check(!Object.keys(args).length, 'INPUT')
          return run()
        },
      },
      ...tasks.map((task) => ({
        ...taskContract(task),
        ...(task.direction && { direction: task.direction }),
        run: async (args: Record<string, unknown>) =>
          run({ channel: task.proof.channel, execute: task.prepare(args) }),
      })),
    ],
  }
}
