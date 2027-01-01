import { realpath } from 'node:fs/promises'
import { isDeepStrictEqual as same } from 'node:util'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import { z } from 'zod'
import { VERSION } from '../version.js'
import { call } from '../client.js'
import { stateExamples, stateSource, verifyStateSources } from './desktop-state-plan.js'
import { chainDesktop } from './desktop-chain.js'
import { inputSha256, mergeFields, targetFields } from './desktop-params.js'
import { readDesktopExample, type DesktopExample } from './desktop-example.js'
import { ensureDesktop as check } from './desktop-host.js'
import { openDesktop } from './desktop.js'
import { textResource } from './desktop-text-search.js'
import { chainSource, hash, type ChainSource } from './local.js'
import { desktopMode, pinnedLive, verifyApp, type Grant, type Manifest } from './manifest.js'

export type ComposeOptions = Grant & {
  pin: string
  with: string
  withPin: string
  demo: string
  check: string
  approvePlan?: string
  confirmTrials?: boolean
  out?: string
}

function plannedName(first: string, second: string, state?: ChainSource['plan']['state']) {
  if (state) first = 'desktop_' + state.fields.map((f) => f.tool.slice('desktop_'.length)).join('_')
  const short = (name: string) => name.replace(/^desktop_(?:task_|effect_(?:press|menu)_)?/, '')
  const a = short(first),
    b = short(second)
  const name = 'desktop_task_' + a + '_then_' + b
  if (name.length <= 63) return name
  // Keep both command endings visible even when menu paths are long.
  const tail = (s: string) =>
    s.length <= 15 ? s : s.slice(-15).replace(/^[^_]*_/, '') || s.slice(-15)
  return 'desktop_task_' + tail(a) + '_then_' + tail(b) + '_' + hash(name).slice(0, 12)
}
type Example = Omit<DesktopExample, 'mode' | 'input'> & {
  mode: ChainSource['plan']['mode']
  input: Record<string, unknown>
}
function argumentsFor(e: Example, target: ChainSource['plan']['target']) {
  if (!target) {
    check(!e.target, 'COMPOSE_EXAMPLES')
    return e.input
  }
  check(e.target?.field === target.field, 'COMPOSE_EXAMPLES')
  return mergeFields(e.input, target, e.target.args)
}
function witness(e: Example, target: ChainSource['plan']['target']) {
  return {
    digest: e.digest,
    traceSha256: e.traceSha256,
    inputSha256: inputSha256(argumentsFor(e, target)),
    handoffSha256: hash(e.handoff),
    outputSha256: hash(e.output),
  }
}

const operation = z.object({ name: z.string(), channel: z.string().min(1).max(80) })
const batchProof = {
  form: z.strictObject({ form: operation }).transform((v) => v.form),
  effect: z
    .strictObject({ effects: z.object({ operations: z.tuple([operation]) }) })
    .transform((v) => v.effects.operations[0]),
  keypad: z.strictObject({ operations: z.tuple([operation]) }).transform((v) => v.operations[0]),
}

// Derive the only possible result-label change from the pinned operation
// order and calibrated channels, never from agreement between two examples.
function resultChange(m: Manifest, name: string) {
  if (m.source.type !== 'desktop' || !m.source.suggestions) return
  const { plans } = m.source.suggestions
  const batch = m.identity.batch
  const tools = plans.map((p) => p.name)
  check(
    Array.isArray(batch) &&
      batch.length === plans.length &&
      tools.includes(name) &&
      same(
        tools,
        m.actions.filter((t) => t.mutates).map((t) => t.name),
      ),
    'COMPOSE_SOURCE',
  )
  const channels = plans.map((plan, i) => {
    const item = batchProof[plan.kind].safeParse(batch[i])
    check(item.success && item.data.name === plan.name, 'COMPOSE_SOURCE')
    const channel = item.data.channel
    if (plan.kind !== 'keypad') check(channel === (plan.result ?? plan.tools[0]), 'COMPOSE_SOURCE')
    return channel
  })
  const initial = channels[0]!
  const selected = channels[tools.indexOf(name)]!
  return initial === selected ? undefined : { initial, selected, tools }
}

// The paths come from the user's explicit selection, never from a demonstration
// or an MCP launch configuration. Check both pins before opening either app.
async function dependencies(s: ChainSource) {
  const { plan, demo, check: held } = s
  check(
    s.first.pin !== s.second.pin &&
      s.first.directory !== s.second.directory &&
      plan.name === plannedName(plan.first, plan.second, plan.state) &&
      plan.name !== plan.first &&
      plan.name !== plan.second &&
      demo.inputSha256 !== held.inputSha256 &&
      demo.handoffSha256 !== held.handoffSha256 &&
      demo.outputSha256 !== held.outputSha256 &&
      demo.digest !== held.digest,
    'COMPOSE_EXAMPLES',
  )
  async function select(
    ref: ChainSource['first'],
    name: string,
    mode: 'task' | 'text' | 'state' | 'document',
    image?: string,
  ) {
    check((await realpath(ref.directory)) === ref.directory, 'COMPOSE_SOURCE')
    const m = await pinnedLive(ref.directory, ref.pin)
    const a = m.actions.filter((t) => t.mutates && t.name === name)
    const { source } = m
    check(
      source.type === 'desktop' &&
        m.edit &&
        a.length === 1 &&
        m.actions.some((t) => t.name === 'desktop_read' && !t.mutates) &&
        (mode === 'state'
          ? stateSource(source)
          : mode === 'document'
            ? !desktopMode(source)
            : desktopMode(source) === mode),
      'COMPOSE_SOURCE',
    )
    check(source.image === image, 'IMAGE_GRANT')
    const schema = a[0]!.inputSchema
    const properties = schema.properties
    check(
      schema.type === 'object' &&
        properties &&
        typeof properties === 'object' &&
        !Array.isArray(properties) &&
        schema.additionalProperties === false &&
        Array.isArray(schema.required) &&
        same(Object.keys(properties).sort(), [...schema.required].sort()),
      'COMPOSE_SOURCE',
    )
    return { m, source, schema, properties }
  }
  const first = await select(s.first, plan.first, plan.mode, s.image)
  const second = await select(
    s.second,
    plan.second,
    plan.state ? 'document' : plan.target ? 'task' : 'text',
    s.withImage ?? s.image,
  )
  if (plan.state) {
    const properties = verifyStateSources(plan.state, first.m, second.m, plan.second)
    return {
      first: {
        ...first,
        properties,
        schema: { ...first.schema, properties, required: Object.keys(properties) },
      },
      second,
    }
  }
  if (plan.target) {
    const expected = targetFields(
      Object.keys(first.properties),
      Object.keys(second.properties),
      plan.target.field,
    )
    check(same(expected, plan.target), 'COMPOSE_SOURCE')
  }
  return { first, second }
}
function evidence(s: ChainSource) {
  return {
    approval: hash(JSON.stringify({ engine: VERSION, source: s })),
    plan: s.plan,
    pins: [s.first.pin, s.second.pin],
    binding: s.plan.state
      ? {
          from: s.plan.state.read ? 'first.controls.' + s.plan.state.read + '.value' : 'first.text',
          to: 'second.' + s.plan.second + '.value',
          verification: 'both-windows+resource',
        }
      : {
          from: 'first.text',
          to: 'second.' + (s.plan.target?.field ?? 'value'),
          verification: 'window+resource',
        },
    demo: s.demo,
    check: s.check,
  }
}
export async function prepareComposition(directory: string, o: ComposeOptions) {
  const current = await pinnedLive(directory, o.pin)
  let demo: Example, held: Example, state: ChainSource['plan']['state']
  if (stateSource(current.source)) {
    const learned = await stateExamples(o)
    demo = learned.demo
    held = learned.held
    state = learned.state
  } else {
    ;[demo, held] = await Promise.all([readDesktopExample(o.demo), readDesktopExample(o.check)])
  }
  const { first, second, mode } = demo
  const target =
    demo.target &&
    targetFields(
      Object.keys(demo.input),
      [demo.target.field, ...Object.keys(demo.target.args)],
      demo.target.field,
    )
  const source = chainSource.parse({
    type: 'chain',
    image: o.linuxImage,
    withImage: o.withLinuxImage,
    first: { directory: await realpath(directory), pin: o.pin },
    second: { directory: await realpath(o.with), pin: o.withPin },
    plan: {
      name: plannedName(first, second, state),
      first,
      second,
      mode,
      ...(state ? { state } : {}),
      ...(target ? { target } : {}),
    },
    demo: witness(demo, target),
    check: witness(held, target),
  })
  const apps = await dependencies(source)
  const validator = new AjvJsonSchemaValidator()
  const validate = (schema: typeof apps.first.schema) =>
    validator.getValidator(schema as Parameters<typeof validator.getValidator>[0])
  const left = validate(apps.first.schema)
  const right = validate(apps.second.schema)
  const firstChange = resultChange(apps.first.m, first)
  const secondChange = resultChange(apps.second.m, second)
  for (const e of [demo, held]) {
    check(
      e.pin === (state?.prior?.pin ?? o.pin) &&
        e.withPin === (state?.prior?.withPin ?? o.withPin) &&
        e.first === first &&
        e.second === second &&
        e.mode === mode &&
        same(e.firstChange, firstChange) &&
        same(e.secondChange, secondChange) &&
        left(e.input).valid &&
        right({ ...e.target?.args, [target?.field ?? 'value']: e.handoff }).valid,
      'COMPOSE_EXAMPLES',
    )
  }
  const properties = target
    ? mergeFields(
        apps.first.properties,
        target,
        Object.fromEntries(
          Object.entries(apps.second.properties).filter(([k]) => k !== target.field),
        ),
      )
    : apps.first.properties
  const preview = {
    ...evidence(source),
    applications: [apps.first.source.file, apps.second.source.file],
    inputSchema: { ...apps.first.schema, properties, required: Object.keys(properties) },
  }
  // Run the sealed tool over stdio before exposing its directory. A forged
  // recording cannot establish an expected result simply by agreeing with itself.
  async function verify(client: Client) {
    for (const e of [demo, held]) {
      const result = await call(client, source.plan.name, argumentsFor(e, target))
      const view = await call(client, 'desktop_read', {})
      const { applied, ...returned } = result
      const { contents } = await client.readResource({ uri: textResource })
      const file = contents[0]
      check(
        applied === true &&
          same(returned, view) &&
          view.text === e.output &&
          view.handoffSha256 === hash(e.handoff) &&
          view.traceSha256 === e.traceSha256 &&
          same(view.document, {
            uri: textResource,
            bytes: Buffer.byteLength(e.output),
            sha256: hash(e.output),
          }) &&
          contents.length === 1 &&
          file?.uri === textResource &&
          file.mimeType === 'text/plain' &&
          'blob' in file &&
          file.blob === Buffer.from(e.output).toString('base64'),
        'COMPOSE_REPLAY',
      )
    }
  }
  return { source, preview, verify }
}

async function reopen(
  { m, source }: Pick<Awaited<ReturnType<typeof dependencies>>['second'], 'm' | 'source'>,
  blankDocument?: string,
) {
  const app = await openDesktop(
    source,
    m.identity,
    m.actions.map((t) => t.name),
    undefined,
    blankDocument,
  )
  try {
    verifyApp(m, app)
    return app
  } catch (e) {
    await app.close()
    throw e
  }
}

export async function openChain(s: ChainSource, expected?: Manifest['identity']) {
  const identity = evidence(s)
  if (expected) check(same(expected, identity), 'COMPOSE_PROOF')
  const app = await chainDesktop(
    s.plan,
    async () => {
      const apps = await dependencies(s)
      const first = await reopen(apps.first)
      try {
        return {
          first,
          second: await reopen(apps.second, s.plan.state ? s.plan.second : undefined),
        }
      } catch (e) {
        await first.close()
        throw e
      }
    },
    [s.demo, s.check],
  )
  return { ...app, identity }
}
