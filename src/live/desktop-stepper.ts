import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { VERSION } from '../version.js'
import { ensureDesktop as check, type DesktopView } from './desktop-host.js'
import { locate, type Candidate } from './desktop.js'
import { suitableForTrial } from './desktop-task-suggest.js'
import type { TaskBinding } from './desktop-task.js'
import type { LiveApp } from './types.js'
import { hash } from './local.js'

type Button = Pick<Candidate, 'name' | 'title'>
export type StepperProposal = {
  approval: string
  title: string
  tool: string
  initial: number
  increase: Button
  decrease: Button
}

const stamp = (x: unknown) => hash(JSON.stringify(x))
const offsets = [0, 1, 2, 1, 0, -1, -2, -1, 0]
const radius = 12

// Only a single, unambiguous, canonically rendered integer is eligible.
// Its line number is not used to relocate it when the layout changes.
function meter(view: DesktopView) {
  const numeric = view.lines.filter((line) => /[0-9]/.test(line))
  if (numeric.length !== 1) return
  const value = Number(numeric[0])
  if (!Number.isSafeInteger(value) || String(value) !== numeric[0]) return
  return { index: view.lines.indexOf(numeric[0]!), value }
}

export function proposeStepper(
  view: DesktopView,
  window: string,
  candidates: Candidate[],
): StepperProposal | null {
  const reading = meter(view)
  if (!reading || view.menus !== undefined || view.controls.some((c) => c.kind === 'menu'))
    return null
  const pattern = /^(Increase|Decrease) ([A-Za-z][A-Za-z0-9]*(?: [A-Za-z0-9]+)*)$/i
  // Count the raw controls as well. inspect() excludes visually ambiguous
  // names, which must not make another, unrelated pair appear unique.
  if (view.controls.filter((c) => pattern.test(c.label)).length !== 2) return null
  const pair = candidates.filter((item) => {
    const c = locate(view, item.control)
    return (
      c &&
      c.kind === 'press' &&
      ['BUTTON', 'PUSH_BUTTON', 'AXButton'].includes(c.role) &&
      !c.disabled &&
      c.value === undefined &&
      !c.groups &&
      c.path.length > 0 &&
      c.label === item.title &&
      pattern.test(c.label) &&
      suitableForTrial(item.title)
    )
  })
  const up = pair.find((c) => /^Increase /i.test(c.title))
  const down = pair.find((c) => /^Decrease /i.test(c.title))
  if (
    !up ||
    !down ||
    same(up.control.path, down.control.path) ||
    !same(up.control.path.slice(0, -1), down.control.path.slice(0, -1))
  )
    return null
  const title = up.title.slice(9)
  if (title.length < 2 || title.length > 32 || title !== down.title.slice(9)) return null
  const tool = 'desktop_set_' + title.toLowerCase().replaceAll(' ', '_')
  if (candidates.some((c) => c.name === tool)) return null
  const button = ({ name, title }: Candidate) => ({ name, title })
  const plan = { title, tool, initial: reading.value, increase: button(up), decrease: button(down) }
  return { approval: stamp([VERSION, 'stepper', window, plan, offsets, radius]), ...plan }
}

export async function learnStepper(
  b: TaskBinding,
  proposal: StepperProposal,
  expected?: Record<string, unknown>,
): Promise<LiveApp> {
  const { initial, increase, decrease, title, tool } = proposal
  const reading = meter(b.start)
  check(
    reading && reading.value === initial && same(b.actions, [increase.name, decrease.name]),
    'STEPPER_SCOPE',
  )
  const at = (value: number): DesktopView => {
    const lines = [...b.start.lines]
    lines[reading.index] = String(value)
    return { ...b.start, lines }
  }
  // This is an execution budget measured from the starting point, not
  // an inferred minimum or maximum of the application.
  function proof(step: number) {
    const min = initial - radius * step,
      max = initial + radius * step
    check(
      Number.isSafeInteger(step) &&
        step > 0 &&
        Number.isSafeInteger(min) &&
        Number.isSafeInteger(max) &&
        Number.isSafeInteger(max - min),
      'STEPPER_STEP',
    )
    return { repeats: 2, step, min, max, states: offsets.map((n) => stamp(at(initial + n * step))) }
  }

  async function press(value: number, direction: number, step?: number) {
    const before = await b.read()
    check(same(before, at(value)), 'STEPPER_CHANGED')
    const index = direction > 0 ? 0 : 1
    const target = b.locate(before, index)
    check(
      target &&
        !target.disabled &&
        target.kind === 'press' &&
        target.value === undefined &&
        target.label === (index ? decrease.title : increase.title),
      'STEPPER_CHANGED',
    )
    const { after, applied } = await b.perform(before, target)
    const actual = meter(after)
    check(
      applied && actual && same(after, at(actual.value)) && same(await b.read(), after),
      'STEPPER_READBACK',
    )
    const delta = direction * (actual.value - value)
    check(delta > 0 && (step === undefined || delta === step), 'STEPPER_STEP')
    return { value: actual.value, after }
  }

  let evidence: ReturnType<typeof proof>
  if (expected) {
    // Reconnection checks the entire recorded trajectory, without presses.
    const saved = expected.stepperEvidence as { step?: unknown } | undefined
    check(
      typeof saved?.step === 'number' && same(expected.stepperProposal, proposal),
      'STEPPER_PROOF',
    )
    evidence = proof(saved.step)
    check(same(saved, evidence), 'STEPPER_PROOF')
  } else {
    let calibrated: ReturnType<typeof proof> | undefined
    for (let pass = 0; pass < 2; pass++) {
      const start = pass ? await b.next() : await b.read()
      check(same(start, b.start), 'STEPPER_RESET')
      let value = initial
      const observed = [stamp(start)]
      for (let i = 1; i < offsets.length; i++) {
        const direction = offsets[i]! - offsets[i - 1]!
        const result = await press(value, direction, calibrated?.step)
        value = result.value
        calibrated ??= proof(value - initial)
        observed.push(stamp(result.after))
      }
      check(calibrated && value === initial && same(observed, calibrated.states), 'STEPPER_RESET')
    }
    check(calibrated, 'STEPPER_PROOF')
    evidence = calibrated
  }
  const { step, min, max } = evidence
  const inputSchema = {
    value:
      step === 1
        ? z.int().min(min).max(max)
        : z.literal(Array.from({ length: radius * 2 + 1 }, (_, i) => min + i * step)),
  }
  let last = initial,
    busy = false,
    closed = false
  async function close() {
    if (!closed) {
      closed = true
      await b.close()
    }
  }
  async function run(target?: number) {
    check(!busy && !closed, 'SESSION')
    busy = true
    try {
      check(same(await b.read(), at(last)), 'STEPPER_CHANGED')
      const applied = target !== undefined && target !== last
      if (applied) {
        const count = (target - last) / step
        check(Number.isInteger(count) && Math.abs(count) <= 2 * radius, 'STEPPER_SCOPE')
        for (let i = 0; i < Math.abs(count); i++)
          last = (await press(last, Math.sign(count), step)).value
        check(last === target, 'STEPPER_READBACK')
      }
      const text = String(last)
      return {
        title: b.start.title,
        text,
        controls: [{ kind: 'range', label: title, tool, value: text }],
        ...(target === undefined
          ? {}
          : { applied, ...(!applied ? { reason: 'Already set.' } : {}) }),
      }
    } catch (e) {
      await close()
      throw e
    } finally {
      busy = false
    }
  }
  return {
    identity: { stepperProposal: proposal, stepperEvidence: evidence },
    close,
    tools: [
      {
        name: 'desktop_read',
        description: 'Read the observed numeric setting.',
        mutates: false,
        inputSchema: {},
        run: async (args) => {
          check(!Object.keys(args).length, 'INPUT')
          return run()
        },
      },
      {
        name: tool,
        description:
          'Set ' +
          JSON.stringify(title) +
          ' to the requested integer, in steps of ' +
          step +
          '. Each press is checked against the visible reading. Repeating the current value makes no change.',
        inputSchema,
        mutates: true,
        run: async (args) => {
          const parsed = z.strictObject(inputSchema).safeParse(args)
          check(parsed.success, 'INPUT')
          return run(parsed.data.value)
        },
      },
    ],
  }
}
