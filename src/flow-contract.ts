import { z } from 'zod'
import { identifier, label, pathName } from './primitives.js'

const choices = z
  .array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/))
  .min(1)
  .max(64)
  .refine((values) => new Set(values).size === values.length, 'Duplicate option')
const binding = z
  .strictObject({
    name: identifier,
    kind: z.enum(['input', 'textarea', 'select']),
    locator: z.enum(['name', 'placeholder', 'label']),
    caption: label,
    min: z.number().int().min(1).max(4096),
    max: z.number().int().min(1).max(4096),
    choices: choices.optional(),
    options: z.array(label).max(64).optional(),
  })
  .refine(
    (b) =>
      b.max >= b.min &&
      (b.kind === 'select'
        ? b.locator !== 'placeholder' &&
          !!b.choices &&
          b.choices.length === b.options?.length &&
          b.choices.every((v) => v.length >= b.min && v.length <= b.max)
        : !b.choices && !b.options),
  )
const press = z.strictObject({ action: z.literal('enter'), name: identifier })
const fill = z.strictObject({ action: z.literal('set'), name: identifier })
const click = z.strictObject({
  action: z.literal('click'),
  button: label,
  kind: z.enum(['button', 'submit']),
  form: z.strictObject({ path: pathName, method: z.enum(['get', 'post']) }).nullable(),
})
const step = z.discriminatedUnion('action', [press, fill, click])
export const receiptTags = [
  'output',
  'label',
  'span',
  'li',
  'p',
  'strong',
  'td',
  'h1',
  'h2',
  'h3',
  'div',
] as const
export const flow = z
  .strictObject({
    provider: z.literal('flow'),
    inputs: z.array(binding).min(1).max(16),
    steps: z.array(step).min(2).max(32),
    post: pathName.nullable(),
    demonstrations: z.number().int().min(1).max(8),
    result: z.strictObject({ tag: z.enum(receiptTags), match: identifier, reload: z.boolean() }),
  })
  .refine((c) => {
    const fields = new Map(c.inputs.map((i) => [i.name, i]))
    if (
      fields.size !== c.inputs.length ||
      c.steps.at(-1)?.action === 'set' ||
      !fields.has(c.result.match)
    )
      return false
    const filled = new Set<string>()
    for (const action of c.steps) {
      if (action.action === 'click') continue
      const field = fields.get(action.name)
      if (!field) return false
      if (action.action === 'enter') {
        if (!filled.has(action.name) || field.kind !== 'input') return false
      } else {
        if (filled.has(action.name)) return false
        filled.add(action.name)
      }
    }
    return filled.size === fields.size
  }, 'Inconsistent demonstration steps')
export type Flow = z.infer<typeof flow>
export type FlowInput = Flow['inputs'][number]
export type FlowStep = Flow['steps'][number]
export type FlowClick = Extract<FlowStep, { action: 'click' }>
