import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { digest } from '../generate/project.js'
import { ensureDesktop as check } from './desktop-host.js'
import { bindDocument, bindState } from './desktop-state-chain.js'
import { traceSha256 } from './desktop-example.js'
import { textInput } from './desktop-text.js'
import { checks, textResource } from './desktop-text-search.js'
import { chainSource, desktopSelection, hash, taskOutput, type ChainSource } from './local.js'
import type { LiveApp } from './types.js'
import { inputSha256, mergeFields, splitFields, targetFields } from './desktop-params.js'

export { inputSha256 } from './desktop-params.js'
type Plan = ChainSource['plan']
type Pair = { first: LiveApp; second: LiveApp }
const observation = z.object({
  title: z.string(),
  text: z.union([z.literal(''), taskOutput]),
  controls: z
    .array(
      z.strictObject({
        kind: z.enum(['result', 'multiline', 'operation']),
        label: z.string(),
        value: z.string().optional(),
        tool: z.string().optional(),
        disabled: z.literal(false).optional(),
      }),
    )
    .min(1),
  document: z
    .strictObject({ uri: z.literal(textResource), bytes: z.int(), sha256: z.string() })
    .optional(),
})

function bind(
  app: LiveApp,
  name: string,
  mode: Plan['mode'],
  onBlank?: (v: z.infer<typeof observation>) => void,
) {
  const reads = app.tools.filter((t) => t.name === 'desktop_read')
  const writes = app.tools.filter((t) => t.name === name)
  const files = app.exports?.filter((e) => e.extension === 'txt')
  check(
    reads.length === 1 &&
      !reads[0]!.mutates &&
      writes.length === 1 &&
      writes[0]!.mutates &&
      files?.length === 1 &&
      files[0]!.mediaType === 'text/plain',
    'CHAIN_SCOPE',
  )
  const read = reads[0]!,
    tool = writes[0]!,
    file = files[0]!
  const schema = z.strictObject(tool.inputSchema)
  const fields = Object.keys(tool.inputSchema)
  check(
    mode === 'text' ? same(fields, ['value']) : fields.length >= 1 && fields.length <= 3,
    'CHAIN_SCOPE',
  )
  const contract = {
    description: tool.description,
    schema: z.toJSONSchema(schema, { io: 'input' }),
  }

  // Single-operation editors put the tool on the document itself. Multi-operation
  // editors and tasks expose separate operation controls after the result.
  function project(raw: unknown) {
    const parsed = observation.safeParse(raw)
    check(parsed.success, 'CHAIN_READBACK')
    const { controls, text } = parsed.data
    const field = controls[0]!
    check(
      field.kind === (mode === 'task' ? 'result' : 'multiline') &&
        field.value === text &&
        (field.tool === undefined || (mode === 'text' && controls.length === 1)) &&
        controls.slice(1).every((c) => c.kind === 'operation' && c.tool && c.value === undefined) &&
        controls.filter((c) => c.tool === name).length === 1,
      'CHAIN_READBACK',
    )
    return parsed.data
  }
  async function blank() {
    const v = project(await read.run({}))
    check(v.text === '' && v.document === undefined, 'CHAIN_READBACK')
    onBlank?.(v)
  }
  async function verify(output?: Record<string, unknown>) {
    const returned = output && project(output)
    const view = project(await read.run({}))
    const { document, text } = view
    check(
      (!returned || same(view, returned)) &&
        document?.sha256 === hash(text) &&
        document.bytes === Buffer.byteLength(text) &&
        file.read().equals(Buffer.from(text)),
      'CHAIN_READBACK',
    )
    return { text, stamp: hash(JSON.stringify(view)) }
  }
  async function run(input: Record<string, unknown>) {
    check(schema.safeParse(input).success, 'CHAIN_INPUT')
    const output = await tool.run(input)
    check(output.applied === true, 'CHAIN_READBACK')
    return { ...(await verify(output)), output }
  }
  return { tool, contract, blank, run, verify, file }
}

function bindProducer(first: LiveApp, second: LiveApp, mode: 'task' | 'text', name: string) {
  check(first !== second && (mode === 'task' || mode === 'text'), 'CHAIN_SCOPE')
  const source = bind(first, name, mode)
  let stamp: string | undefined
  async function run(input: Record<string, unknown>) {
    stamp = undefined
    const result = await source.run(input)
    stamp = result.stamp
    return result
  }
  async function verify() {
    const fresh = await source.verify()
    check(fresh.stamp === stamp, 'CHAIN_READBACK')
    return fresh
  }
  return { ...source, run, verify }
}

export function bindResultDocument(
  first: LiveApp,
  second: LiveApp,
  mode: 'task' | 'text',
  name: string,
  document: string,
  blank: string,
) {
  const source = bindProducer(first, second, mode, name)
  return { first: source, second: bindDocument(second, document, blank, source.verify) }
}

const textReply = observation.strict().extend({
  applied: z.literal(true),
  changed: z.boolean(),
  states: z.array(digest).min(3).max(4),
})

export function bindResultTransform(
  first: LiveApp,
  second: LiveApp,
  mode: 'task' | 'text',
  name: string,
  transform: string,
) {
  const op = transform.slice('desktop_'.length)
  check(transform === 'desktop_' + op && Object.hasOwn(checks, op), 'CHAIN_SCOPE')
  const source = bindProducer(first, second, mode, name)
  let empty: z.infer<typeof observation> | undefined
  const target = bind(second, transform, 'text', (view) => {
    check(!empty || same(empty, view), 'CHAIN_READBACK')
    empty = view
  })
  check(same(target.contract.schema, z.toJSONSchema(textInput, { io: 'input' })), 'CHAIN_SCOPE')

  async function run(input: Record<string, unknown>) {
    const args = textInput.safeParse(input)
    check(args.success, 'CHAIN_HANDOFF')
    const { text } = await source.verify()
    check(text === args.data.value, 'CHAIN_HANDOFF')
    // The editor can change while waiting for the producer's independent read.
    await target.blank()
    check(source.file.read().equals(Buffer.from(text)), 'CHAIN_READBACK')
    const result = await target.run({ value: text })
    const output = textReply.safeParse(result.output)
    check(output.success && empty, 'CHAIN_READBACK')
    const { changed, states, controls } = output.data
    // A genuine transform can have fixed points. Only a changed result
    // needs a final state distinct from the filled editor.
    check(
      result.text === checks[op as keyof typeof checks](text) &&
        changed === (result.text !== text) &&
        states[0] !== states[1] &&
        (!changed || states[1] !== states.at(-1)) &&
        same(controls, [{ ...empty.controls[0], value: result.text }, ...empty.controls.slice(1)]),
      'CHAIN_READBACK',
    )
    return result
  }
  return { first: source, second: { ...target, run } }
}

export async function dispose(pair: Pair) {
  const results = await Promise.allSettled(
    [...new Set([pair.first, pair.second])].map(async (app) => app.close()),
  )
  check(
    results.every((r) => r.status === 'fulfilled'),
    'CHAIN_CLOSE',
  )
}

function bindPair({ first, second }: Pair, plan: Plan) {
  if (plan.mode === 'state') return bindState(first, second, plan.state!, plan.second)
  if (plan.document)
    return bindResultDocument(
      first,
      second,
      plan.mode,
      plan.first,
      plan.second,
      plan.document.blank,
    )
  if (plan.transform) return bindResultTransform(first, second, plan.mode, plan.first, plan.second)
  return {
    first: bind(first, plan.first, plan.mode),
    second: bind(second, plan.second, plan.target ? 'task' : 'text'),
  }
}

export async function chainDesktop(
  raw: Plan,
  connect: () => Promise<Pair>,
  examples: readonly ChainSource['demo'][] = [],
): Promise<LiveApp> {
  const parsed = chainSource.shape.plan.safeParse(raw)
  check(
    parsed.success &&
      parsed.data.name !== 'desktop_read' &&
      [parsed.data.first, parsed.data.second].every(
        (name) => desktopSelection.safeParse([name]).success,
      ),
    'CHAIN_SCOPE',
  )
  const plan = Object.freeze(parsed.data)
  async function open() {
    const apps = await connect()
    try {
      check(apps.first !== apps.second, 'CHAIN_SCOPE')
      const { first, second } = bindPair(apps, plan)
      if (plan.target) {
        const mapping = targetFields(
          Object.keys(first.tool.inputSchema),
          Object.keys(second.tool.inputSchema),
          plan.target.field,
        )
        check(same(mapping, plan.target), 'CHAIN_FIELDS')
      }
      return {
        first,
        second,
        contracts: [first.contract, second.contract],
        close: () => dispose(apps),
      }
    } catch (e) {
      await dispose(apps)
      throw e
    }
  }

  let active = open()
  const { first, second, contracts } = await active
  const inputSchema = plan.target
    ? mergeFields(
        first.tool.inputSchema,
        plan.target,
        Object.fromEntries(
          Object.entries(second.tool.inputSchema).filter(([key]) => key !== plan.target!.field),
        ),
      )
    : { ...first.tool.inputSchema }
  const input = z.strictObject(inputSchema)
  let last:
    | {
        text: string
        handoffSha256: string
        traceSha256: string
        stamps: string[]
        session: Awaited<typeof active>
      }
    | undefined
  let busy = false,
    closing: Promise<void> | undefined
  function close() {
    last = undefined
    return (closing ??= active.then(
      (session) => session.close(),
      () => {},
    ))
  }

  function result() {
    check(!closing, 'SESSION')
    const text = last?.text ?? ''
    return {
      title: plan.name,
      text,
      controls: [
        { kind: 'result', label: 'Result', value: text },
        { kind: 'operation', label: plan.name.replaceAll('_', ' '), tool: plan.name },
      ],
      ...(last && {
        handoffSha256: last.handoffSha256,
        traceSha256: last.traceSha256,
        verification: 'chain',
        document: { uri: textResource, bytes: Buffer.byteLength(text), sha256: hash(text) },
      }),
    }
  }

  async function run(args?: Record<string, unknown>) {
    check(!busy && !closing, 'SESSION')
    busy = true
    try {
      if (args && last) {
        // Never apply a new editor input over a previous result.
        last = undefined
        active = active.then(async (prior) => {
          await prior.close()
          check(!closing, 'SESSION')
          return open()
        })
      }
      const session = await active
      check(!closing && same(contracts, session.contracts), 'CHAIN_SCOPE')
      const { first, second } = session
      if (last) {
        const stamps = [(await first.verify()).stamp, (await second.verify()).stamp]
        check(same(stamps, last.stamps), 'CHAIN_READBACK')
      } else {
        await first.blank()
        await second.blank()
      }
      if (!args) return result()
      check(!closing, 'SESSION')
      const inputHash = inputSha256(args)
      const expected = examples.find((e) => e.inputSha256 === inputHash)
      const parts = splitFields(args, plan.target)
      const initial = await first.run(parts.first)
      const handoffSha256 = hash(initial.text)
      // Never send a different result to the receiving application for a previously reviewed input.
      check(!expected || expected.handoffSha256 === handoffSha256, 'COMPOSE_REPLAY')
      const handoff = { ...parts.other, [plan.target?.field ?? 'value']: initial.text }
      check(z.strictObject(second.tool.inputSchema).safeParse(handoff).success, 'CHAIN_HANDOFF')
      // Each application may have been idle for the entire other operation.
      // Check the destination before writing and the producer before returning.
      await second.blank()
      check(!closing, 'SESSION')
      const final = await second.run(handoff)
      check((await first.verify()).stamp === initial.stamp, 'CHAIN_READBACK')
      check(!closing, 'SESSION')
      const proof = traceSha256(initial.output, final.output)
      check(
        !expected || (expected.outputSha256 === hash(final.text) && expected.traceSha256 === proof),
        'COMPOSE_REPLAY',
      )
      last = {
        text: final.text,
        handoffSha256,
        traceSha256: proof,
        stamps: [initial.stamp, final.stamp],
        session,
      }
      return { ...result(), applied: true }
    } catch (e) {
      await close()
      if (e instanceof Error && /^DESKTOP_[A-Z_]+$/.test(e.message)) throw e
      throw Error('DESKTOP_CHAIN_FAILED')
    } finally {
      busy = false
    }
  }

  return {
    identity: { plan },
    tools: [
      {
        name: 'desktop_read',
        description:
          'Recheck both desktop results and return only the final text and handoff digest.',
        mutates: false,
        inputSchema: {},
        run: async (args) => {
          check(!Object.keys(args).length, 'INPUT')
          return run()
        },
      },
      {
        name: plan.name,
        description:
          first.tool.description +
          (plan.target
            ? ' Pass the verified result to ' +
              plan.target.field +
              ' of the second task. Supply its other arguments as ' +
              JSON.stringify(plan.target.parameters) +
              '. '
            : ' Pass the verified result directly to the second editor. ') +
          second.tool.description,
        mutates: true,
        inputSchema,
        run: async (args) => {
          const parsed = input.safeParse(args)
          check(
            parsed.success &&
              (plan.mode !== 'text' || textInput.safeParse({ value: parsed.data.value }).success),
            'CHAIN_INPUT',
          )
          return run(parsed.data)
        },
      },
    ],
    exports: [
      {
        extension: 'txt',
        mediaType: 'text/plain',
        read: () => {
          check(!busy && !closing && last, 'CHAIN_MISSING')
          try {
            const bytes = Buffer.from(last.text)
            check(
              hash(last.session.first.file.read()) === last.handoffSha256 &&
                last.session.second.file.read().equals(bytes),
              'CHAIN_READBACK',
            )
            return bytes
          } catch {
            void close().catch(() => {})
            throw Error('DESKTOP_CHAIN_READBACK')
          }
        },
      },
    ],
    close,
  }
}
