import { realpath } from 'node:fs/promises'
import { isDeepStrictEqual as same } from 'node:util'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import { z } from 'zod'
import { VERSION } from '../version.js'
import { call } from '../client.js'
import { stateExamples, stateSource, verifyStateSources } from './desktop-state-plan.js'
import { resultChoices, tryResults, verifyResultDiscovery } from './desktop-result-discovery.js'
import { chainDesktop } from './desktop-chain.js'
import {
  discoveryPlan,
  trySettings,
  verifyDiscovery,
  type PairRefs,
} from './desktop-state-discovery.js'
import { inputSha256, mergeFields, targetFields, plannedName } from './desktop-params.js'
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
  demo?: string
  check?: string
  discoverState?: boolean
  discoverResult?: boolean
  approvePlan?: string
  confirmTrials?: boolean
  out?: string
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
    plan.state || plan.document ? 'document' : plan.target ? 'task' : 'text',
    s.withImage ?? s.image,
  )
  if (plan.state) {
    const properties = verifyStateSources(plan.state, first.m, second.m, plan.second)
    if (plan.state.discovery) verifyDiscovery(s, first.m, second.m)
    return {
      first: {
        ...first,
        properties,
        schema: { ...first.schema, properties, required: Object.keys(properties) },
      },
      second,
    }
  }
  if (plan.document || plan.transform) await verifyResultDiscovery(s, first.m, second.m)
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
    approval:
      s.plan.document?.approval ??
      s.plan.transform?.approval ??
      s.plan.state?.discovery?.approval ??
      hash(JSON.stringify({ engine: VERSION, source: s })),
    plan: s.plan,
    pins: [s.first.pin, s.second.pin],
    binding:
      s.plan.document || s.plan.transform
        ? {
            from: 'first.text',
            to: 'second.' + s.plan.second + '.value',
            verification: 'both-windows+resource',
          }
        : s.plan.state
          ? {
              from:
                s.plan.state.discovery?.projection === 'labels'
                  ? 'first.controls'
                  : s.plan.state.read
                    ? 'first.controls.' + s.plan.state.read + '.value'
                    : 'first.text',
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
  if (o.discoverState !== undefined || o.discoverResult !== undefined) {
    check(
      ((o.discoverState === true && o.discoverResult === undefined) ||
        (o.discoverResult === true && o.discoverState === undefined)) &&
        o.demo === undefined &&
        o.check === undefined,
      'COMPOSE_SCOPE',
    )
    return discoverComposition(directory, o)
  }
  const { demo: folder, check: heldOut } = o
  check(
    typeof folder === 'string' && folder && typeof heldOut === 'string' && heldOut,
    'COMPOSE_SCOPE',
  )
  const current = await pinnedLive(directory, o.pin)
  let demo: Example, held: Example, state: ChainSource['plan']['state']
  if (stateSource(current.source)) {
    const learned = await stateExamples({ ...o, demo: folder, check: heldOut }, current)
    demo = learned.demo
    held = learned.held
    state = learned.state
  } else {
    ;[demo, held] = await Promise.all([readDesktopExample(folder), readDesktopExample(heldOut)])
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
    ...(await references(directory, o)),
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
  return { source, preview, verify: verifyTrials(source, [demo, held]) }
}

function verifyTrials(source: ChainSource, trials: Example[]) {
  return async (client: Client) => {
    for (const e of trials) {
      const result = await call(client, source.plan.name, argumentsFor(e, source.plan.target))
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
}

async function reopen(m: Manifest, blankDocument?: string) {
  check(m.source.type === 'desktop', 'COMPOSE_SOURCE')
  const app = await openDesktop(
    m.source,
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
      return openPair(
        apps.first.m,
        apps.second.m,
        s.plan.state || s.plan.document ? s.plan.second : undefined,
      )
    },
    [s.demo, s.check],
  )
  return { ...app, identity }
}

async function references(directory: string, o: ComposeOptions): Promise<PairRefs> {
  return {
    image: o.linuxImage,
    withImage: o.withLinuxImage,
    first: { directory: await realpath(directory), pin: o.pin },
    second: { directory: await realpath(o.with), pin: o.withPin },
  }
}

async function openPair(left: Manifest, right: Manifest, document?: string) {
  const first = await reopen(left)
  try {
    return { first, second: await reopen(right, document) }
  } catch (error) {
    await first.close()
    throw error
  }
}

async function discoverComposition(directory: string, o: ComposeOptions) {
  const refs = await references(directory, o)
  async function load(ref: PairRefs['first']) {
    check((await realpath(ref.directory)) === ref.directory, 'COMPOSE_SOURCE')
    return pinnedLive(ref.directory, ref.pin)
  }
  const first = await load(refs.first),
    second = await load(refs.second)
  // The offline suggestion has no authority to open or change either app.
  // Bind every calibration run to the reviewed proposal and both pins.
  const grant =
    o.confirmOpen === true &&
    o.confirmEdit === true &&
    o.confirmShare === true &&
    o.confirmTrials === true
      ? o.approvePlan
      : undefined
  if (o.discoverResult) {
    const choices = await resultChoices(refs, first, second)
    const choice = choices.find((c) => c.approval === grant)
    async function learn() {
      check(choice, 'COMPOSE_SCOPE')
      const { trials, ...recipient } = await tryResults(choice, async () =>
        openPair(
          await load(refs.first),
          await load(refs.second),
          choice.transform ? undefined : choice.plan.second,
        ),
      )
      const source = chainSource.parse({
        type: 'chain',
        ...refs,
        plan: { ...choice.plan, ...recipient },
        demo: witness(trials[0], undefined),
        check: witness(trials[1], undefined),
      })
      return { source, verify: verifyTrials(source, [...trials]) }
    }
    return { preview: { choices: structuredClone(choices) }, learn }
  }
  const preview = discoveryPlan(refs, first, second)
  async function learn() {
    check(grant === preview.approval, 'COMPOSE_SCOPE')
    const { state, trials } = await trySettings(preview, async () =>
      openPair(await load(refs.first), await load(refs.second), preview.plan.second),
    )
    const source = chainSource.parse({
      type: 'chain',
      ...refs,
      plan: { ...preview.plan, state },
      demo: witness(trials[0], undefined),
      check: witness(trials[1], undefined),
    })
    return { source, verify: verifyTrials(source, trials) }
  }
  return { preview: structuredClone(preview), learn }
}
