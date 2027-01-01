import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { ensureDesktop as check } from './desktop-host.js'
import {
  changeState,
  documentView,
  projectState,
  stateStamp,
  stateValue,
  stateView,
  type StatePlan,
  type StateView,
} from './desktop-state.js'
import { statePlan, taskString } from './local.js'
import type { LiveApp, LiveTool } from './types.js'

function lookup(app: LiveApp, name: string) {
  const tools = app.tools.filter((t) => t.name === name)
  const tool = tools[0]
  const write = name !== 'desktop_read'
  check(
    tools.length === 1 &&
      tool &&
      tool.mutates === write &&
      same(Object.keys(tool.inputSchema), write ? ['value'] : []) &&
      (!write || !tool.inputSchema.value!.safeParse(undefined).success),
    'CHAIN_SCOPE',
  )
  return tool
}

function contract({ name, description, inputSchema }: LiveTool) {
  return { name, description, schema: z.toJSONSchema(z.strictObject(inputSchema), { io: 'input' }) }
}

// The raw windows have no export. Keep only text obtained by an independent
// desktop_read, and invalidate it if a later observation fails to match.
function observe<T>(app: LiveApp, schema: z.ZodType<T>, project: (v: T) => string) {
  const read = lookup(app, 'desktop_read')
  let saved: { text: string; stamp: string } | undefined
  async function current() {
    const view = schema.safeParse(await read.run({}))
    check(view.success, 'CHAIN_READBACK')
    return view.data
  }
  async function commit(expected: T) {
    const actual = await current()
    check(same(actual, expected), 'CHAIN_READBACK')
    saved = { text: project(actual), stamp: stateStamp(actual) }
    return { ...saved }
  }
  async function verify() {
    const prior = saved
    saved = undefined
    check(prior, 'CHAIN_MISSING')
    const view = await current()
    check(stateStamp(view) === prior.stamp && project(view) === prior.text, 'CHAIN_READBACK')
    saved = prior
    return { ...prior }
  }
  const file = {
    read() {
      check(saved, 'CHAIN_MISSING')
      return Buffer.from(saved.text)
    },
  }
  return { current, commit, verify, file }
}

export function bindState(first: LiveApp, second: LiveApp, state: StatePlan, document: string) {
  const plan = statePlan.safeParse(state)
  check(first !== second && plan.success, 'CHAIN_SCOPE')
  const { fields, read, start, blank, discovery } = plan.data
  const labels = discovery?.projection === 'labels'
  const steps = fields.map(({ tool, parameter }) => ({ action: lookup(first, tool), parameter }))
  const source = observe(first, stateView, (view) => projectState(view, read, labels))
  const tool = {
    description:
      (labels ? 'Write one line per setting as label=value, in the following order. ' : '') +
      steps.map(({ parameter, action }) => parameter + ' → ' + action.description).join(' '),
    inputSchema: Object.fromEntries(
      steps.map(({ parameter, action }) => [parameter, action.inputSchema.value!]),
    ),
  }

  async function initial() {
    const view = await source.current()
    // A generated report must cover exactly the ordered fields in the approved plan.
    // A single recorded setting may instead project just its selected value.
    check(
      stateStamp(view) === start &&
        steps.every(({ action }) => view.controls.some((c) => c.tool === action.name)) &&
        (!discovery ||
          same(
            view.controls.map((c) => c.tool),
            fields.map((f) => f.tool),
          )) &&
        (read === undefined
          ? (labels ? view.text === '' : view.text.length > 0) &&
            view.controls.length === fields.length
          : view.text === ''),
      'CHAIN_READBACK',
    )
    return view
  }

  async function adjust(input: Record<string, unknown>) {
    const args = z.strictObject(tool.inputSchema).safeParse(input)
    check(args.success, 'CHAIN_INPUT')
    let view: StateView = await initial()
    const states = [start]
    for (const { action, parameter } of steps) {
      const value = args.data[parameter]
      if (Object.is(stateValue(view, action.name), value)) continue
      const expected = changeState(view, action.name, value)
      const { applied, ...returned } = await action.run({ value })
      check(applied === true && same(returned, expected), 'CHAIN_READBACK')
      view = await source.current()
      check(same(view, expected), 'CHAIN_READBACK')
      states.push(stateStamp(view))
    }
    const checked = await source.commit(view)
    return { ...checked, output: { states: [...states, checked.stamp] } }
  }
  return {
    first: {
      tool,
      contract: steps.map(({ action, parameter }) => ({ parameter, ...contract(action) })),
      blank: async () => {
        await initial()
      },
      run: adjust,
      verify: source.verify,
      file: source.file,
    },
    second: bindDocument(second, document, blank, source.verify),
  }
}

// Both state reports and computed results can fill only the reviewed blank
// document. Recheck the producer before the last inspection of that document.
export function bindDocument(
  app: LiveApp,
  document: string,
  blank: string,
  verifySource: () => Promise<{ text: string }>,
) {
  check(app.tools.length === 2 && /^desktop_set_[a-z0-9_]+$/.test(document), 'CHAIN_SCOPE')
  const writer = lookup(app, document)
  const target = observe(app, documentView, (view) => view.controls[0]!.value)

  async function blankDocument() {
    const view = await target.current()
    check(
      stateStamp(view) === blank &&
        view.controls[0].tool === document &&
        view.controls[0].value === '',
      'CHAIN_READBACK',
    )
    return view
  }

  async function fill(input: Record<string, unknown>) {
    const value = input.value
    const parsed = z.strictObject(writer.inputSchema).safeParse(input)
    check(
      parsed.success &&
        parsed.data.value === value &&
        taskString.safeParse(value).success &&
        value === (await verifySource()).text,
      'CHAIN_HANDOFF',
    )
    const before = await blankDocument()
    const { applied, ...returned } = await writer.run({ value })
    const after = documentView.safeParse(returned)
    check(
      applied === true &&
        after.success &&
        same(after.data, {
          ...before,
          title: after.data.title,
          controls: [{ ...before.controls[0], value }],
        }),
      'CHAIN_READBACK',
    )
    const checked = await target.commit(after.data)
    return { ...checked, output: { states: [blank, checked.stamp] } }
  }
  return {
    tool: { description: writer.description, inputSchema: writer.inputSchema },
    contract: contract(writer),
    blank: async () => {
      await blankDocument()
    },
    run: fill,
    verify: target.verify,
    file: target.file,
  }
}
