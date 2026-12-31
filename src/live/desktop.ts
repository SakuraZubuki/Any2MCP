import { z } from 'zod'
import { setTimeout as pause } from 'node:timers/promises'
import { isDeepStrictEqual as same } from 'node:util'
import { hash, type DesktopSource } from './local.js'
import {
  startApp,
  script,
  ensureDesktop as check,
  type DesktopControl,
  type DesktopView,
  type DesktopHost,
} from './desktop-host.js'
import type { LiveApp, LiveTool } from './types.js'
export { getDesktopSource } from './desktop-host.js'

const digest = (value: unknown) => hash(JSON.stringify(value))
const names: Record<string, string> = {
  '+': 'plus',
  '-': 'minus',
  '−': 'minus',
  '×': 'multiply',
  '÷': 'divide',
  '=': 'equals',
  '.': 'point',
  '±': 'sign',
  '⌫': 'backspace',
  π: 'pi',
  '√': 'root',
  '(': 'left_paren',
  ')': 'right_paren',
  '%': 'percent',
  'x²': 'square',
  xʸ: 'power',
}
function spec(c: DesktopControl) {
  const { value, disabled, ...fixed } = c
  return fixed
}
type Spec = ReturnType<typeof spec>
function key(c: Spec) {
  const symbol = Object.hasOwn(names, c.label) ? names[c.label] : undefined
  const slug = (s: string) =>
    s
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 31)
  const label =
    slug(c.identifier) || symbol || slug(c.label) || c.kind + '_' + digest(c.label).slice(0, 7)
  return 'desktop_' + (c.kind === 'press' || c.kind === 'radio' ? 'press' : 'set') + '_' + label
}
function inspect(view: DesktopView) {
  const candidates: Candidate[] = []
  const seen = new Set<string>()
  for (const c of view.controls) {
    if (
      view.controls.filter((other) => other.label.normalize('NFC') === c.label.normalize('NFC'))
        .length !== 1
    )
      continue
    const control = spec(c)
    const base = key(control)
    const name = seen.has(base) ? base + '_' + digest(control).slice(0, 7) : base
    check(!seen.has(name), 'COLLISION')
    seen.add(name)
    candidates.push({ name, control })
  }
  return candidates
}
type Candidate = { name: string; control: Spec }
function locate(view: DesktopView, control: Spec) {
  const matches = view.controls.filter(
    (c) => c.label.normalize('NFC') === control.label.normalize('NFC'),
  )
  return matches.length === 1 && same(spec(matches[0]!), control) ? matches[0] : undefined
}
function schema(c: Spec): Record<string, z.ZodType> {
  switch (c.kind) {
    case 'check':
      return { value: z.boolean() }
    case 'range':
      return { value: z.number().min(c.min!).max(c.max!) }
    case 'text':
    case 'multiline':
      return {
        value: z
          .string()
          .max(512)
          .regex(
            c.kind === 'text'
              ? /^[^\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]*$/u
              : /^[^\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]*$/u,
          ),
      }
    default:
      return {}
  }
}
type Value = string | number | boolean
function matches(control: DesktopControl, value?: Value) {
  if (control.kind === 'press') return false
  if (control.kind === 'radio') return control.value === true
  if (control.kind === 'range') return Number(control.value) === value
  return control.value === value
}
async function settle(host: DesktopHost, first?: DesktopView, until?: (v: DesktopView) => boolean) {
  let view = first ?? (await host.read())
  const limit = Date.now() + 1600
  do {
    await pause(75)
    const next = await host.read()
    if (same(view, next) && (!until || until(next) || Date.now() >= limit - 120)) return next
    view = next
  } while (Date.now() < limit)
  throw new Error('DESKTOP_UNSTABLE')
}

// A successful AX call is only an acknowledgement. A second independent
// observation must show the requested value or a visible effect of the press.
async function perform(
  host: DesktopHost,
  before: DesktopView,
  target: DesktopControl,
  value?: Value,
) {
  const observed = (after: DesktopView) => {
    if (target.kind === 'press') return !same(before, after)
    const current = locate(after, spec(target))
    return current !== undefined && matches(current, value)
  }
  const first = await host.act(target, value)
  const after = await settle(host, first, observed)
  return { after, applied: observed(after) }
}
function sample(c: DesktopControl, index: number): Value | undefined {
  if (c.kind === 'text' || c.kind === 'multiline')
    return String(index + 2) === c.value ? '1' : String(index + 2)
  if (c.kind === 'check') return !c.value
  if (c.kind === 'range') {
    const middle = c.min! / 2 + c.max! / 2
    return Number(c.value) === middle ? c.min : middle
  }
}
type Trial = {
  name: string
  sample?: Value
  before: string
  after: string
  changed: boolean
  revealed: string[]
}
async function exercise(host: DesktopHost, start: DesktopView, chosen: Candidate[]) {
  let view = start
  const results: Trial[] = []
  check(chosen.length > 0 && chosen.length <= 16, 'TRIAL_SCOPE')
  for (const { control, name } of chosen) {
    const target = locate(view, control)
    check(target && !target.disabled, 'TRIAL_CHANGED')
    const value = sample(target, results.length)
    const { after, applied } = await perform(host, view, target, value)
    results.push({
      name,
      ...(value !== undefined ? { sample: value } : {}),
      before: digest(view),
      after: digest(after),
      changed: applied,
      revealed: after.controls
        .filter(
          (v) =>
            !v.disabled && !view.controls.some((prev) => prev.label === v.label && !prev.disabled),
        )
        .map((v) => v.label),
    })
    view = after
  }
  return results
}

export async function openDesktop(
  source: DesktopSource,
  expected?: Record<string, unknown>,
  scope?: string[],
): Promise<LiveApp> {
  const bridge = await script()
  const bridgeDigest = hash(bridge)
  if (expected) check(expected.bridgeDigest === bridgeDigest, 'CHANGED')
  let host = await startApp(source, bridge)
  const close = () => host.close()
  try {
    const start = await settle(host, host.view)
    const candidates = inspect(start)
    const bundle = host.bundle
    const initial = digest(start)
    const approval = digest({
      digest: source.digest,
      file: source.file,
      bundle,
      initial,
      bridgeDigest,
      candidates,
    })
    if (expected) check(expected.approval === approval, 'CHANGED')
    if (source.approval) check(source.approval === approval && !source.controls.length, 'APPROVAL')
    const chosen = candidates.filter(
      (x) => source.approval || source.controls.includes(x.control.label),
    )
    check(source.approval ? chosen.length > 0 : chosen.length === source.controls.length, 'SCOPE')
    let trials: Trial[] = []
    if (source.trials) {
      if (expected) {
        const shape = z
          .array(
            z.strictObject({
              name: z.string(),
              sample: z.union([z.string(), z.number(), z.boolean()]).optional(),
              before: z.string(),
              after: z.string(),
              changed: z.boolean(),
              revealed: z.array(z.string()),
            }),
          )
          .max(16)
        trials = shape.parse(expected.trials)
        check(
          same(
            trials.map((t) => t.name),
            chosen.map((x) => x.name),
          ),
          'CHANGED',
        )
      } else {
        const next = async () => {
          await host.close()
          host = await startApp(source, bridge)
          const state = await settle(host, host.view)
          check(host.bundle === bundle && digest(state) === initial, 'TRIAL_RESET')
          return state
        }
        trials = await exercise(host, start, chosen)
        const clean = await next()
        check(same(trials, await exercise(host, clean, chosen)), 'TRIAL_CHANGED')
        await next()
      }
    }
    const enabled = chosen.filter(
      ({ name }) =>
        (!scope?.length || scope.includes(name)) &&
        (!source.trials || trials.some((t) => t.name === name && t.changed)),
    )
    if (chosen.length && !expected) check(enabled.length, 'UNVERIFIED')
    const identity = { bundle, bridgeDigest, initial, approval, candidates, trials }
    function read(view: DesktopView) {
      return {
        title: view.title,
        text: view.lines.join('\n'),
        controls: view.controls.map((c) => {
          const entry = enabled.find((candidate) => locate(view, candidate.control) === c)
          return {
            kind: c.kind,
            label: c.label,
            ...(c.value === undefined ? {} : { value: c.value }),
            ...(c.disabled ? { disabled: true } : entry ? { tool: entry.name } : {}),
          }
        }),
      }
    }
    let busy = false,
      closed = false
    async function run(candidate?: Candidate, value?: Value): Promise<Record<string, unknown>> {
      check(!busy && !closed, 'SESSION')
      busy = true
      try {
        const before = await settle(host)
        if (!candidate) return read(before)
        const target = locate(before, candidate.control)
        if (!target || target.disabled)
          return { applied: false, reason: 'Control unavailable or changed.', ...read(before) }
        if (matches(target, value))
          return { applied: false, reason: 'Already set.', ...read(before) }
        const { after, applied } = await perform(host, before, target, value)
        const addedLines = after.lines.filter((line) => !before.lines.includes(line))
        return {
          applied,
          ...(applied
            ? {}
            : {
                dispatched: true,
                reason:
                  'Action dispatched. No matching change observed. Do not repeat it automatically.',
              }),
          ...(addedLines.length ? { addedLines } : {}),
          ...read(after),
        }
      } catch (error) {
        closed = true
        await close()
        throw error
      } finally {
        busy = false
      }
    }
    const action = ({ name, control }: Candidate): LiveTool => {
      const inputSchema = schema(control)
      const verb = ['press', 'radio'].includes(control.kind) ? 'Press' : 'Set'
      return {
        name,
        description:
          verb +
          ' ' +
          JSON.stringify(control.label) +
          ' (' +
          control.kind +
          ') in the desktop window. Returns current window text and values.',
        inputSchema,
        mutates: true,
        run: async (input) => {
          check(z.strictObject(inputSchema).safeParse(input).success, 'INPUT')
          return run({ name, control }, input.value as Value | undefined)
        },
      }
    }
    return {
      identity,
      close,
      tools: [
        {
          name: 'desktop_read',
          description: 'Read the current desktop window, results and available controls.',
          inputSchema: {},
          mutates: false,
          run: async (input) => {
            check(!Object.keys(input).length, 'INPUT')
            return run()
          },
        },
        ...enabled.map(action),
      ],
    }
  } catch (e) {
    await close()
    throw e
  }
}
