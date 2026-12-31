import { z } from 'zod'
import { widgetKey, widgetText } from '../widget/index.js'

export const wizardText = widgetText.refine((v) => v.length <= 256)
export const maxSteps = 4
export const maxInputs = 4
export const maxProbes = 64
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const count = z.int().min(1).max(3)
const index = z.int().min(0).max(2)
const step = z
  .strictObject({
    digest,
    fields: z.array(widgetKey).max(3),
    buttons: count,
    button: index,
  })
  .refine((s) => s.button < s.buttons)
const terminal = z
  .strictObject({ digest, displays: count, output: index })
  .refine((s) => s.output < s.displays)
const candidates = z
  .int()
  .min(1)
  .max(3 * maxProbes)
export const wizardContract = z
  .strictObject({
    provider: z.literal('wizard'),
    documentDigest: digest,
    steps: z.array(step).min(2).max(maxSteps),
    terminal,
    training: z.int().min(2).max(6),
    heldOut: z.int().min(1).max(3),
    probes: z.int().min(1).max(maxProbes),
    candidates,
    survivors: z.array(candidates).min(2).max(6),
    inputs: z
      .array(z.strictObject({ name: widgetKey, min: z.literal(1), max: z.literal(256) }))
      .min(1)
      .max(maxInputs),
    outputs: z.tuple([
      z.strictObject({ name: z.literal('result'), min: z.literal(1), max: z.literal(4096) }),
    ]),
  })
  .refine((c) => {
    const assigned = c.steps.flatMap((s) => s.fields).sort()
    return (
      assigned.length === c.inputs.length &&
      c.inputs.every(({ name }, i) => name === assigned[i] && (!i || name > assigned[i - 1]!)) &&
      c.survivors.length === c.training &&
      c.survivors.at(-1) === 1 &&
      c.survivors.every((n, i) => n <= (i ? c.survivors[i - 1]! : c.candidates)) &&
      c.candidates >= c.terminal.displays &&
      c.probes >= c.steps.length - 1 + Math.ceil(c.candidates / 3) + c.training - 1 + c.heldOut
    )
  })
export type WizardContract = z.infer<typeof wizardContract>
export type Step = WizardContract['steps'][number]
