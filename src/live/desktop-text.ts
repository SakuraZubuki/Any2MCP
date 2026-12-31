import { z } from 'zod'
import { hash } from './local.js'
import { ensureDesktop as check, type DesktopControl, type DesktopView } from './desktop-host.js'
import type { LiveApp } from './types.js'

// Independent postconditions, never a fallback implementation. Only the editor's
// observed text may leave the application as a successful result.
const checks = {
  uppercase: (s: string) => s.toUpperCase(),
  lowercase: (s: string) => s.toLowerCase(),
  invert_case: (s: string) =>
    Array.from(s, (c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join(''),
  strip_trailing_spaces: (s: string) => s.replace(/[ \t]+(?=\n|$)/g, ''),
  duplicate_last_line: (s: string) => s + '\n' + s.slice(s.lastIndexOf('\n') + 1),
}
type Operation = keyof typeof checks
const samples = ['zEbRa 47  \n  aLPHa\t树   ', 'East 号  \n sUn 8 \nGReen 码  ']
const evidence = z
  .object({
    sample: z.string(),
    observed: z.string(),
    states: z
      .array(z.string().regex(/^[a-f0-9]{64}$/))
      .min(3)
      .max(4),
  })
  .strict()
type Evidence = z.infer<typeof evidence>
const stamp = (v: DesktopView) => hash(JSON.stringify(v))
const input = z.strictObject({
  value: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[^\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\p{Cs}]*$/u),
})

type Binding = {
  start: DesktopView
  actions: string[]
  locate: (view: DesktopView, index: number) => DesktopControl | undefined
  perform: (
    view: DesktopView,
    target: DesktopControl,
    value?: string,
  ) => Promise<{ after: DesktopView; applied: boolean }>
  next: () => Promise<DesktopView>
  read: () => Promise<DesktopView>
  close: () => Promise<void>
}

// The order is approved by the operator. Infer meaning from effects, never
// from the executable name, captions, menu language or guessed shortcuts.
export async function learnDesktopText(
  b: Binding,
  expected?: Record<string, unknown>,
): Promise<LiveApp> {
  const { start, actions, locate } = b
  const doc = (view: DesktopView) => {
    const field = locate(view, 0)
    check(
      field?.kind === 'multiline' &&
        !field.disabled &&
        typeof field.value === 'string' &&
        view.controls.every((c) => c === field || c.kind === 'menu'),
      'TEXT_SCOPE',
    )
    return field
  }
  check(
    (actions.length === 2 || actions.length === 3) &&
      doc(start).value === '' &&
      actions.slice(1).every((_, i) => locate(start, i + 1)?.kind === 'menu'),
    'TEXT_SCOPE',
  )
  async function replay(view: DesktopView, value: string) {
    const states = [stamp(view)]
    for (let i = 0; i < actions.length; i++) {
      const target = locate(view, i)
      check(target && !target.disabled, 'TEXT_CHANGED')
      const { after, applied } = await b.perform(view, target, i === 0 ? value : undefined)
      const field = doc(after)
      if (i === 0) check(applied && field.value === value, 'TEXT_INPUT')
      if (i === 1 && actions.length === 3)
        check(applied && field.value === value && field.selected === value, 'TEXT_SELECTION')
      states.push(stamp(after))
      view = after
    }
    return { view, proof: { sample: value, observed: doc(view).value as string, states } }
  }
  const trials: Evidence[] = []
  if (expected) {
    const stored = z.array(evidence).length(samples.length).safeParse(expected.trials)
    check(stored.success, 'TEXT_PROOF')
    for (const [i, t] of stored.data.entries()) {
      check(
        t.sample === samples[i] &&
          t.states.length === actions.length + 1 &&
          t.states[0] === stamp(start) &&
          new Set(t.states).size === t.states.length,
        'TEXT_PROOF',
      )
      trials.push(t)
    }
  } else {
    let view = start
    for (const value of samples) {
      trials.push((await replay(view, value)).proof)
      view = await b.next()
    }
  }
  const matched = (Object.keys(checks) as Operation[]).filter((op) =>
    trials.every((t) => t.sample !== t.observed && checks[op](t.sample) === t.observed),
  )
  check(matched.length === 1, 'TEXT_UNVERIFIED')
  const operation = matched[0]!
  const name = 'desktop_' + operation
  const plan = actions.map((tool, i) => (i ? { tool } : { tool, argument: 'value' }))
  const identity = { trials, textOperation: { name, plan, resource: 'live://session/export/txt' } }
  let last: string | undefined
  let busy = false,
    closed = false
  async function close() {
    if (closed) return
    closed = true
    last = undefined
    await b.close()
  }
  function result(view: DesktopView) {
    const field = doc(view)
    check(field.value === (last ?? ''), 'TEXT_CHANGED')
    return {
      title: view.title,
      text: field.value,
      controls: [{ kind: field.kind, label: field.label, value: field.value, tool: name }],
      ...(last !== undefined
        ? {
            document: {
              uri: identity.textOperation.resource,
              sha256: hash(last),
              bytes: Buffer.byteLength(last),
            },
          }
        : {}),
    }
  }
  async function run(value?: string) {
    check(!busy && !closed, 'SESSION')
    busy = true
    try {
      const before = await b.read()
      const current = result(before)
      if (value === undefined) return current
      last = undefined
      const { view, proof } = await replay(before, value)
      check(proof.observed === checks[operation](value), 'TEXT_RESULT')
      last = proof.observed
      return { ...result(view), applied: true, changed: last !== value, states: proof.states }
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
          check(last !== undefined && !closed && !busy, 'TEXT_MISSING')
          return Buffer.from(last, 'utf8')
        },
      },
    ],
    tools: [
      {
        name: 'desktop_read',
        description: 'Read the current document and last verified UTF-8 export in this session.',
        inputSchema: {},
        mutates: false,
        run: async (args) => {
          check(Object.keys(args).length === 0, 'INPUT')
          return run()
        },
      },
      {
        name,
        description:
          'Replace the temporary document with the exact supplied value and use the editor to ' +
          operation.replaceAll('_', ' ') +
          '. Returns the observed text. The last checked result is at live://session/export/txt.',
        inputSchema: input.shape,
        mutates: true,
        run: async (args) => {
          const parsed = input.safeParse(args)
          check(parsed.success, 'INPUT')
          return run(parsed.data.value)
        },
      },
    ],
  }
}
