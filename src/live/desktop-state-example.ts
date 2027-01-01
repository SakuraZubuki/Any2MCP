import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { digest } from '../generate/project.js'
import { parseJson } from '../strict-json.js'
import { exampleReader, traceSha256 } from './desktop-example.js'
import {
  changeState,
  documentView,
  projectState,
  stateStamp,
  stateView,
  type DocumentView,
  type StateView,
} from './desktop-state.js'
import { hash, taskString } from './local.js'

export type StateExample = {
  pin: string
  withPin: string
  start: StateView
  blank: DocumentView
  final: StateView
  writes: string[]
  second: string
  handoff: string
  output: string
  digest: string
  traceSha256: string
}

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('DESKTOP_EXAMPLE')
}

// Only the combined client adds aliases. Preserve all other fields so the
// strict per-window schemas can reject unexpected controls and evidence.
const aliases = (prefix: string) =>
  z.looseObject({
    controls: z
      .array(
        z.looseObject({
          tool: z
            .string()
            .startsWith(prefix)
            .transform((name) => name.slice(prefix.length)),
        }),
      )
      .min(1)
      .max(8),
  })
const first = aliases('first_').transform((v) => stateView.parse(v))
const second = aliases('second_').transform((v) => documentView.parse(v))
const step = z.strictObject({
  tool: z.string(),
  input: z.strictObject({ value: z.union([taskString, z.int(), z.boolean()]) }),
  output: z.looseObject({ applied: z.literal(true) }).transform(({ applied, ...v }) => v),
})
const session = z.strictObject({
  version: z.literal(1),
  pin: digest,
  withPin: digest,
  model: z.string().max(160).optional(),
  goal: z.string().max(8192).optional(),
  answer: z.string(),
  initial: z.strictObject({ first_desktop_read: first, second_desktop_read: second }),
  steps: z.array(step).min(2).max(9),
  final: stateView,
  other: documentView,
})

export async function readStateExample(dir: string): Promise<StateExample> {
  try {
    const read = await exampleReader(dir)
    const { pin, withPin, initial, steps, final, other } = session.parse(
      parseJson(await read('session.json', 256 * 1024)),
    )
    const { first_desktop_read: start, second_desktop_read: blank } = initial
    const target = steps.pop()!
    const [document] = blank.controls
    check(pin !== withPin && document.value === '' && target.tool === 'second_' + document.tool)
    const writes: string[] = []
    const states = [stateStamp(start)]
    let before = start
    for (const { tool, input, output } of steps) {
      check(tool.startsWith('first_'))
      const name = tool.slice('first_'.length)
      check(!writes.includes(name))
      const after = first.parse(output)
      check(!same(before, after) && same(after, changeState(before, name, input.value)))
      writes.push(name)
      states.push(stateStamp(after))
      before = after
    }
    check(same(before, final) && (start.text !== '' || writes.length === 1))
    const handoff = taskString.parse(target.input.value)
    check(handoff === projectState(final, start.text ? undefined : writes[0]))
    // Editing can mark the title dirty. Its observed title must still agree
    // exactly across the action, the terminal view and the saved readback.
    check(
      same(other, { ...blank, title: other.title, controls: [{ ...document, value: handoff }] }),
    )
    check(same(second.parse(target.output), other))
    check(same(parseJson(await read('desktop.json', 64 * 1024)), final))
    check(same(parseJson(await read('other-desktop.json', 64 * 1024)), other))
    const data = {
      pin,
      withPin,
      start,
      blank,
      final,
      writes,
      second: document.tool,
      handoff,
      output: other.controls[0].value,
    }
    const proof = traceSha256(
      { states: [...states, stateStamp(final)] },
      { states: [stateStamp(blank), stateStamp(other)] },
    )
    return { ...data, traceSha256: proof, digest: hash(JSON.stringify({ data, proof })) }
  } catch {
    throw Error('DESKTOP_EXAMPLE')
  }
}
