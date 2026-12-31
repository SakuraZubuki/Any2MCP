import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Browser } from 'playwright-core'
import { z } from 'zod'
import { identifier, localOrigin, pathName } from '../primitives.js'
import { readLayout, recording, validRecording, type RecordedLayout } from '../show/identity.js'
import { inspect, selectors, type Layout } from './dom.js'
import { fetchDocument, withPage, WidgetFailure, type DocumentSnapshot } from './page.js'

const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const digest = z.string().regex(/^[0-9a-f]{64}$/)
const sensitive = (name: string) =>
  /password|passwd|passcode|passphrase|secret|token|credential|api.?key|credit.?card|cc.?num|otp|pwd|e.?mail|username|login|private.?key|cookie|phone|passport|密码|口令|登录|凭据|验证码|密钥|令牌|邮箱|账号|银行卡|身份证|电话|手机/i.test(
    name.normalize('NFKC'),
  )
const key = identifier.refine((name) => !sensitive(name))
const text = z
  .string()
  .min(1)
  .max(256)
  .refine((v) => v === v.trim() && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(v))
export { text as widgetText, key as widgetKey, sensitive as sensitiveWidgetField }
const output = z
  .string()
  .min(1)
  .max(4096)
  .refine((v) => v === v.trim() && !v.includes('\0'))
const field = z.strictObject({ name: key, min: z.literal(1), max: z.literal(256) })
const result = { name: 'result', min: 1, max: 4096 } as const
const route = z.strictObject({
  fields: z.array(z.int().min(0).max(2)).min(1).max(3),
  button: z.int().min(0).max(3),
  output: z.int().min(0).max(3),
})
export const widgetContract = z
  .strictObject({
    provider: z.literal('widget'),
    documentDigest: digest,
    layoutDigest: digest,
    route,
    recorded: recording.optional(),
    training: z.int().min(2).max(6),
    heldOut: z.int().min(1).max(3),
    candidates: z.int().min(1).max(96),
    buttons: z.int().min(1).max(4),
    displays: z.int().min(1).max(4),
    inputs: z.array(field).min(1).max(3),
    outputs: z.tuple([
      z.strictObject({ name: z.literal('result'), min: z.literal(1), max: z.literal(4096) }),
    ]),
  })
  .refine(
    (c) =>
      validRecording(c) &&
      c.inputs.length === c.route.fields.length &&
      c.inputs.every(
        (v, i) => (!i || c.inputs[i - 1]!.name < v.name) && c.route.fields.includes(i),
      ) &&
      c.route.button < c.buttons &&
      c.route.output < c.displays &&
      c.candidates === permutations(c.route.fields).length * c.buttons * c.displays,
  )
export type WidgetContract = z.infer<typeof widgetContract>

const example = z.strictObject({
  input: z.preprocess(
    (v) => (v && typeof v === 'object' && Object.hasOwn(v, '__proto__') ? null : v),
    z.record(key, text),
  ),
  expected: output,
})
const examples = z.strictObject({
  training: z.array(example).min(2).max(6),
  heldOut: z.array(example).min(1).max(3),
})
export function parseExamples(raw: unknown, maxFields = 3) {
  const parsed = examples.safeParse(raw)
  if (!parsed.success) throw new WidgetFailure('WIDGET_EXAMPLES')
  const { training, heldOut } = parsed.data
  const keys = Object.keys(training[0]!.input).sort()
  const all = [...training, ...heldOut]
  if (
    !keys.length ||
    keys.length > maxFields ||
    all.some((s) => !isDeepStrictEqual(Object.keys(s.input).sort(), keys)) ||
    keys.some((k) => new Set(training.map((s) => s.input[k])).size < 2) ||
    new Set(training.map((s) => s.expected)).size < 2 ||
    new Set(all.map((s) => JSON.stringify(keys.map((k) => s.input[k])))).size !== all.length
  )
    throw new WidgetFailure('WIDGET_EXAMPLES')
  return { training, heldOut, keys }
}
function permutations(items: number[]): number[][] {
  if (!items.length) return [[]]
  return items.flatMap((item) =>
    permutations(items.filter((other) => other !== item)).map((tail) => [item, ...tail]),
  )
}
type Candidate = { fields: number[]; button: number; displays: number[] }
type Session = { browser: Browser; doc: DocumentSnapshot; layout: RecordedLayout }
const fingerprint = (layout: Layout) => hash(JSON.stringify(layout))

async function attempt(
  { browser, doc, layout }: Session,
  candidate: Pick<Candidate, 'fields' | 'button'>,
  values: string[],
) {
  // Filter impossible assignments before activating a button. Expected answers
  // stay in the coordinator and never enter the page.
  const assignments = candidate.fields.map((index, i) => ({
    index,
    field: layout.fields[index]!,
    value: values[i]!,
  }))
  if (
    assignments.some(({ field, value }) =>
      field.kind === 'select'
        ? !field.choices.includes(value)
        : value.length < field.min ||
          (field.max >= 0 && value.length > field.max) ||
          (field.kind === 'number' && !/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)),
    )
  )
    return []
  return withPage(browser, doc, async (page) => {
    const before = layout.menus ? await readLayout(page) : await page.evaluate(inspect, selectors)
    if (!isDeepStrictEqual(layout, before)) throw new WidgetFailure('WIDGET_CHANGED')
    const checkLayout = async () => {
      const shape: RecordedLayout = layout.menus
        ? await readLayout(page, true)
        : await page.evaluate(inspect, selectors)
      if (
        !isDeepStrictEqual(shape.fields, layout.fields) ||
        !isDeepStrictEqual(shape.labels, layout.labels) ||
        !isDeepStrictEqual(shape.menus, layout.menus) ||
        shape.displays.length !== layout.displays.length
      )
        throw new WidgetFailure('WIDGET_CHANGED')
      return shape
    }
    for (const [i, { index, field, value }] of assignments.entries()) {
      if (i && layout.menus) await checkLayout()
      const control = page.locator(selectors.inputs).nth(index)
      if (field.kind === 'select') await control.selectOption({ value })
      else await control.fill(value)
    }
    const valid = () =>
      page.locator(selectors.inputs).evaluateAll(
        (controls, expected) =>
          controls.length === expected.length &&
          expected.every(({ index, value }) => {
            const el = controls[index]
            return (
              (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) &&
              el.value === value &&
              el.validity.valid
            )
          }),
        assignments.map(({ index, value }) => ({ index, value })),
      )
    const filled = await checkLayout()
    if (!(await valid())) return []
    const button = page.locator(selectors.buttons).nth(candidate.button)
    if (!(await button.isEnabled())) return []
    await button.click()
    // The supported controls compute synchronously. Let the browser paint and
    // report blocked resource attempts before accepting a visible change.
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    )
    const after = await checkLayout()
    if (layout.menus && !(await valid())) throw new WidgetFailure('WIDGET_CHANGED')
    return after.displays.map((value, i) =>
      value !== filled.displays[i] && output.safeParse(value).success ? value : '',
    )
  })
}

async function session<T>(
  url: string,
  expected: WidgetContract | undefined,
  run: (s: Session) => Promise<T>,
  expectedDigest = expected?.documentDigest,
) {
  const { launch } = await import('../browser.js')
  const html = await fetchDocument(url)
  if (expectedDigest !== undefined && expectedDigest !== hash(html))
    throw new WidgetFailure('WIDGET_CHANGED')
  const browser = await launch()
  try {
    const doc = { url, html }
    const layout = await withPage(browser, doc, async (page) =>
      expected?.recorded && (await page.locator('select').count())
        ? readLayout(page)
        : page.evaluate(inspect, selectors),
    )
    if (layout.fields.some((f) => sensitive(f.text))) throw new WidgetFailure('WIDGET_FIELD')
    if (
      expected &&
      (expected.layoutDigest !== fingerprint(layout) ||
        layout.fields.length !== expected.inputs.length ||
        layout.labels.length !== expected.buttons ||
        layout.displays.length !== expected.displays)
    )
      throw new WidgetFailure('WIDGET_CHANGED')
    return await run({ browser, doc, layout })
  } finally {
    await browser.close().catch(() => {})
  }
}

async function infer(
  session: Session,
  { training, heldOut, keys }: ReturnType<typeof parseExamples>,
) {
  const { layout } = session
  if (layout.fields.length !== keys.length) throw new WidgetFailure('WIDGET_FIELDS')
  const displays = layout.displays.map((_, i) => i)
  let remaining: Candidate[] = permutations(keys.map((_, i) => i)).flatMap((fields) =>
    layout.labels.map((_, button) => ({ fields, button, displays })),
  )
  const candidates = remaining.length * displays.length
  const values = (sample: z.infer<typeof example>) => keys.map((k) => sample.input[k]!)
  for (const sample of training) {
    const next: Candidate[] = []
    for (const candidate of remaining) {
      const observed = await attempt(session, candidate, values(sample))
      const valid = candidate.displays.filter((i) => observed[i] === sample.expected)
      if (valid.length) next.push({ ...candidate, displays: valid })
    }
    if (!next.length) throw new WidgetFailure('WIDGET_NO_MATCH')
    remaining = next
  }
  const winner = remaining[0]!
  if (remaining.length !== 1 || winner.displays.length !== 1)
    throw new WidgetFailure('WIDGET_AMBIGUOUS')
  const route = { fields: winner.fields, button: winner.button, output: winner.displays[0]! }
  for (const sample of heldOut)
    if ((await attempt(session, route, values(sample)))[route.output] !== sample.expected)
      throw new WidgetFailure('WIDGET_HOLDOUT_FAILED')
  return widgetContract.parse({
    provider: 'widget',
    documentDigest: hash(session.doc.html),
    layoutDigest: fingerprint(layout),
    route,
    training: training.length,
    heldOut: heldOut.length,
    candidates,
    buttons: layout.labels.length,
    displays: layout.displays.length,
    inputs: keys.map((name) => ({ name, min: 1, max: 256 })),
    outputs: [result],
  })
}

async function checked<T>(work: () => Promise<T>) {
  const { ExecutionFailure } = await import('../browser.js')
  try {
    return await work()
  } catch (error) {
    throw new ExecutionFailure(error instanceof WidgetFailure ? error.message : 'WIDGET_FAILED')
  }
}

export function discoverWidget(
  url: string,
  options: { examples: unknown; expectedDigest?: string },
) {
  return checked(async () => {
    const target = new URL(url)
    const origin = localOrigin.parse(target.origin)
    const path = pathName.parse(target.pathname)
    if (url !== origin && url !== origin + path) throw new WidgetFailure('WIDGET_TARGET')
    const samples = parseExamples(options.examples)
    const contract = await session(
      origin + path,
      undefined,
      (s) => infer(s, samples),
      options.expectedDigest,
    )
    return { origin, path, contract }
  })
}

export function describeWidget(c: WidgetContract) {
  return (
    'Use one offline calculator action selected from ' +
    c.candidates +
    ' routes and checked on ' +
    c.heldOut +
    ' held-out samples.'
  )
}

export function runWidget(
  origin: string,
  path: string,
  contract: WidgetContract,
  args: Record<string, string>,
) {
  return checked(async () => {
    localOrigin.parse(origin)
    pathName.parse(path)
    const c = widgetContract.parse(contract)
    const input = z
      .strictObject(Object.fromEntries(c.inputs.map((f) => [f.name, text])))
      .safeParse(args)
    if (!input.success) throw new WidgetFailure('WIDGET_INPUT')
    return session(origin + path, c, async (s) => {
      const values = c.inputs.map((f) => input.data[f.name]!)
      const result = (await attempt(s, c.route, values))[c.route.output]
      if (!result) throw new WidgetFailure('WIDGET_NO_RESULT')
      return { result }
    })
  })
}
