import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { hash } from './local.js'
import { ensureDesktop as check, type DesktopControl, type DesktopView } from './desktop-host.js'
import type { LiveApp, LiveTool } from './types.js'

import {
  checks,
  findTextRoutes,
  textResource,
  type Evidence,
  type Route,
} from './desktop-text-search.js'
const stamp = (v: DesktopView) => hash(JSON.stringify(v))
export const textInput = z.strictObject({
  value: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[^\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\p{Cs}]*$/u),
})

type Binding = {
  discover?: boolean
  retained?: boolean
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

// Match every step to a reviewed control in the current window. Do not
// derive an operation from captions or an application identifier.
export async function learnDesktopText(
  b: Binding,
  expected?: Record<string, unknown>,
): Promise<LiveApp> {
  const { start, actions, locate } = b
  const discover = b.discover === true
  const fields = actions.map((_, i) => i).filter((i) => locate(start, i)?.kind === 'multiline')
  const document = fields[0]!
  check(
    fields.length === 1 &&
      new Set(actions).size === actions.length &&
      actions.length >= 2 &&
      (discover ? actions.length <= 7 : document === 0 && actions.length <= 3) &&
      actions.every((_, i) => i === document || locate(start, i)?.kind === 'menu'),
    'TEXT_SCOPE',
  )
  // An empty auxiliary field (for example a filter in a side panel) may
  // coexist with the document. Never expose it or accept a change to it.
  const secondary = (view: DesktopView, main: DesktopControl) =>
    view.controls.filter((c) => c !== main && c.kind !== 'menu')
  const initialOthers = secondary(start, locate(start, document)!)
  check(
    initialOthers.every((c) => c.kind === 'text' && c.value === ''),
    'TEXT_SCOPE',
  )
  const doc = (view: DesktopView) => {
    const field = locate(view, document)
    check(
      field?.kind === 'multiline' &&
        !field.disabled &&
        typeof field.value === 'string' &&
        same(secondary(view, field), initialOthers),
      'TEXT_SCOPE',
    )
    return field
  }

  check(doc(start).value === '', 'TEXT_SCOPE')
  async function replay(view: DesktopView, path: number[], value: string, trial = false) {
    const states = [stamp(view)]
    for (const [i, index] of path.entries()) {
      const target = locate(view, index)
      check(target, 'TEXT_CHANGED')
      if (trial && discover && target.disabled && i === path.length - 1) {
        const proof: Evidence = { sample: value, observed: value, states, disabled: true }
        return { view, proof }
      }
      check(!target.disabled, 'TEXT_CHANGED')
      const { after, applied } = await b.perform(view, target, i === 0 ? value : undefined)
      const field = doc(after)
      if (i === 0) check(applied && field.value === value, 'TEXT_INPUT')
      if (i === 1 && path.length === 3)
        check(applied && field.value === value && field.selected === value, 'TEXT_SELECTION')
      states.push(stamp(after))
      view = after
    }
    const field = doc(view)
    const proof: Evidence = {
      sample: value,
      observed: field.value as string,
      states,
      ...(discover && field.selected === value && field.value === value ? { selected: true } : {}),
    }
    return { view, proof }
  }
  let view = start
  const { routes, identity } = await findTextRoutes(
    actions,
    document,
    discover,
    stamp(start),
    async (path, value) => {
      const { proof } = await replay(view, path, value, true)
      view = await b.next()
      return proof
    },
    expected,
    b.retained ? 'retained' : 'search',
  )
  const name = (route: Route) => 'desktop_' + route.operation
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
      controls: [
        {
          kind: field.kind,
          label: field.label,
          value: field.value,
          ...(!discover ? { tool: name(routes[0]!) } : {}),
        },
        ...(discover
          ? routes.map((r) => ({
              kind: 'operation',
              label: r.operation.replaceAll('_', ' '),
              tool: name(r),
            }))
          : []),
      ],
      ...(last !== undefined
        ? {
            document: {
              uri: textResource,
              sha256: hash(last),
              bytes: Buffer.byteLength(last),
            },
          }
        : {}),
    }
  }
  async function run(route?: Route, value?: string) {
    check(!busy && !closed, 'SESSION')
    busy = true
    try {
      const before = await b.read()
      const current = result(before)
      if (!route || value === undefined) return current
      last = undefined
      const { view, proof } = await replay(before, route.path, value)
      check(proof.observed === checks[route.operation](value), 'TEXT_RESULT')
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
      ...routes.map((route): LiveTool => ({
        name: name(route),
        description:
          'Replace the temporary document with the exact supplied value and use the editor to ' +
          (route.operation === 'toggle_case'
            ? 'convert all-lowercase text to uppercase, or mixed and uppercase text to lowercase'
            : route.operation === 'invert_case'
              ? 'invert the case of each letter'
              : route.operation.replaceAll('_', ' ')) +
          '. Returns the observed text. The last checked result is at live://session/export/txt.',
        inputSchema: textInput.shape,
        mutates: true,
        run: async (args) => {
          const parsed = textInput.safeParse(args)
          check(parsed.success, 'INPUT')
          return run(route, parsed.data.value)
        },
      })),
    ],
  }
}
