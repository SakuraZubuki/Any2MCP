import { realpath } from 'node:fs/promises'
import { isDeepStrictEqual as same } from 'node:util'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import { VERSION } from '../version.js'
import { call } from '../client.js'
import { chainDesktop, inputSha256 } from './desktop-chain.js'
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

function plannedName(first: string, second: string) {
  const short = (name: string) => name.replace(/^desktop_(?:task_)?/, '')
  const name = 'desktop_task_' + short(first) + '_then_' + short(second)
  return name.length <= 63 ? name : name.slice(0, 50) + '_' + hash(name).slice(0, 12)
}
function witness(e: DesktopExample) {
  return {
    digest: e.digest,
    traceSha256: e.traceSha256,
    inputSha256: inputSha256(e.input),
    handoffSha256: hash(e.handoff),
    outputSha256: hash(e.output),
  }
}

// The paths come from the user's explicit selection, never from a demonstration
// or an MCP launch configuration. Check both pins before opening either app.
async function dependencies(s: ChainSource) {
  const { plan, demo, check: held } = s
  check(
    s.first.pin !== s.second.pin &&
      s.first.directory !== s.second.directory &&
      plan.name === plannedName(plan.first, plan.second) &&
      plan.name !== plan.first &&
      plan.name !== plan.second &&
      demo.inputSha256 !== held.inputSha256 &&
      demo.handoffSha256 !== held.handoffSha256 &&
      demo.outputSha256 !== held.outputSha256 &&
      demo.digest !== held.digest,
    'COMPOSE_EXAMPLES',
  )
  async function select(ref: ChainSource['first'], name: string, mode: 'task' | 'text') {
    check((await realpath(ref.directory)) === ref.directory, 'COMPOSE_SOURCE')
    const m = await pinnedLive(ref.directory, ref.pin)
    const a = m.actions.filter((t) => t.mutates && t.name === name)
    const { source } = m
    check(
      source.type === 'desktop' &&
        m.edit &&
        a.length === 1 &&
        m.actions.some((t) => t.name === 'desktop_read' && !t.mutates) &&
        desktopMode(source) === mode,
      'COMPOSE_SOURCE',
    )
    check(source.image === s.image, 'IMAGE_GRANT')
    return { m, source, action: a[0]! }
  }
  const first = await select(s.first, plan.first, plan.mode)
  const second = await select(s.second, plan.second, 'text')
  return { first, second }
}
function evidence(s: ChainSource) {
  return {
    approval: hash(JSON.stringify({ engine: VERSION, source: s })),
    plan: s.plan,
    pins: [s.first.pin, s.second.pin],
    binding: { from: 'first.text', to: 'second.value', verification: 'window+resource' },
    demo: s.demo,
    check: s.check,
  }
}
export async function prepareComposition(directory: string, o: ComposeOptions) {
  const [demo, held] = await Promise.all([readDesktopExample(o.demo), readDesktopExample(o.check)])
  const { first, second, mode } = demo
  const source = chainSource.parse({
    type: 'chain',
    image: o.linuxImage,
    first: { directory: await realpath(directory), pin: o.pin },
    second: { directory: await realpath(o.with), pin: o.withPin },
    plan: { name: plannedName(first, second), first, second, mode },
    demo: witness(demo),
    check: witness(held),
  })
  const apps = await dependencies(source)
  const validator = new AjvJsonSchemaValidator()
  const schema = apps.first.action.inputSchema
  const validate = validator.getValidator(schema as Parameters<typeof validator.getValidator>[0])
  for (const e of [demo, held]) {
    check(
      e.pin === o.pin &&
        e.withPin === o.withPin &&
        e.first === first &&
        e.second === second &&
        e.mode === mode &&
        validate(e.input).valid,
      'COMPOSE_EXAMPLES',
    )
  }
  const preview = {
    ...evidence(source),
    applications: [apps.first.source.file, apps.second.source.file],
    inputSchema: schema,
  }
  // Run the sealed tool over stdio before exposing its directory. A forged
  // recording cannot establish an expected result simply by agreeing with itself.
  async function verify(client: Client) {
    for (const e of [demo, held]) {
      const result = await call(client, source.plan.name, e.input)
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

async function reopen({ m, source }: Awaited<ReturnType<typeof dependencies>>['first']) {
  const app = await openDesktop(
    source,
    m.identity,
    m.actions.map((t) => t.name),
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
        return { first, second: await reopen(apps.second) }
      } catch (e) {
        await first.close()
        throw e
      }
    },
    [s.demo, s.check],
  )
  return { ...app, identity }
}
