import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Browser } from 'playwright-core'
import { z } from 'zod'
import type { Capability } from '../capability.js'
import { field, identifier, label, localOrigin, pathName } from '../primitives.js'
import { inspectJourney } from './dom.js'
import { withJourney } from './page.js'

const sensitive = (s: string) =>
  /password|passwd|passcode|passphrase|secret|token|auth(?!or)|session|credential|api.?key|credit.?card|cc.?num|otp|pwd|pin\b|e.?mail|username|login|private.?key|csrf|cookie|account|address|phone|mobile|passport|密码|口令|登录|凭据|验证码|密钥|令牌|邮箱|账号|银行卡|身份证|电话|手机|住址/i.test(
    s.normalize('NFKC'),
  )
const caption = label.refine((v) => !sensitive(v) && !/[\p{Cc}\p{Cf}]/u.test(v))
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const inputs = z
  .array(field)
  .min(1)
  .max(8)
  .refine(
    (fields) =>
      new Set(fields.map((f) => f.name)).size === fields.length &&
      fields.every((f) => !sensitive(f.name) && f.min >= 1 && f.max <= 256),
  )
const layout = z
  .strictObject({
    inputs,
    labels: z.array(caption).min(1).max(8),
    preview: pathName,
    action: pathName,
    reviewButton: caption,
    confirmButton: caption,
    entryHash: hash,
    reviewHash: hash,
  })
  .refine(
    (v) =>
      v.inputs.length === v.labels.length &&
      new Set(v.labels).size === v.labels.length &&
      v.preview !== v.action,
  )
export const journeyContract = layout
  .safeExtend({
    provider: z.literal('journey'),
    output: caption,
    receiptHash: hash,
    match: identifier,
    demonstrations: z.int().min(2).max(6),
  })
  .refine((v) => v.inputs.some((key) => key.name === v.match))
export type JourneyContract = z.infer<typeof journeyContract>
type Layout = z.infer<typeof layout>
type Values = Record<string, string>
type Form = Extract<ReturnType<typeof inspectJourney>, { kind: 'form' }>
type Receipt = { output: string; receiptHash: string; candidates: string[] }

function validate(value: Values, fields: Layout['inputs']) {
  if (Object.keys(value).length !== fields.length) throw new Error()
  for (const f of fields) {
    const item = value[f.name]
    if (
      !Object.hasOwn(value, f.name) ||
      typeof item !== 'string' ||
      item.length < f.min ||
      item.length > f.max ||
      item.trim() !== item ||
      /[\p{Cc}\p{Cf}\p{Cs}]/u.test(item)
    )
      throw new Error()
  }
}
function formFields(form: Form) {
  const controls = inputs.parse(
    form.fields.map(({ name, min, max, caption, hint }) => {
      if (sensitive([name, caption, hint].join(' '))) throw new Error()
      return { name, min, max }
    }),
  )
  const labels = form.fields.map((item) => caption.parse(item.caption))
  if (new Set(labels).size !== controls.length) throw new Error()
  return { controls, labels }
}

async function visit(
  browser: Browser,
  origin: string,
  path: string,
  values: Values,
  onPost: () => void,
  expected?: Layout,
  commit = false,
): Promise<{ layout: Layout; receipt?: Receipt }> {
  return withJourney(browser, origin + path, onPost, async (page, submit) => {
    const start = await page.evaluate(inspectJourney, { phase: 'start' as const })
    if (start.kind !== 'form') throw new Error()
    const { controls, labels } = formFields(start)
    const entryHash = digest(start.structure)
    const preview = pathName.parse(start.action)
    const reviewButton = caption.parse(start.button)
    if (
      preview === path ||
      (expected && (entryHash !== expected.entryHash || preview !== expected.preview))
    )
      throw new Error()
    validate(values, controls)
    const params = new URLSearchParams()
    for (const { name } of controls) {
      await page.locator('input[name="' + name + '"]').fill(values[name]!)
      params.append(name, values[name]!)
    }
    const filled = await page.evaluate(inspectJourney, { phase: 'start' as const, values })
    if (!isDeepStrictEqual(start, filled)) throw new Error()
    await submit({ url: origin + preview + '?' + params.toString() })

    const review = await page.evaluate(inspectJourney, { phase: 'review' as const, values })
    if (review.kind !== 'form') throw new Error()
    const checked = formFields(review)
    const post = new URLSearchParams()
    for (const [i, { name }] of checked.controls.entries()) {
      const index = controls.findIndex((f) => f.name === name)
      if (index === -1 || labels[index] !== checked.labels[i]) throw new Error()
      post.append(name, values[name]!)
    }
    if (checked.controls.length !== controls.length || review.action === path) throw new Error()
    const observed = layout.parse({
      inputs: controls,
      labels,
      preview,
      action: review.action,
      reviewButton,
      confirmButton: review.button,
      entryHash,
      reviewHash: digest(review.structure),
    })
    if (expected && !isDeepStrictEqual(expected, observed)) throw new Error()
    if (!commit) return { layout: observed }
    if (!expected) throw new Error()
    await submit({ url: origin + observed.action, body: post.toString() })

    const end = await page.evaluate(inspectJourney, { phase: 'receipt' as const })
    if (end.kind !== 'receipt') throw new Error()
    const candidates = controls.map((f) => f.name).filter((name) => values[name] === end.value)
    if (!candidates.length) throw new Error()
    return {
      layout: observed,
      receipt: { output: caption.parse(end.label), receiptHash: digest(end.structure), candidates },
    }
  })
}

export async function discoverJourney(url: string, options: { examples: Values[] }) {
  const { launch, ExecutionFailure } = await import('../browser.js')
  let attempted = false
  let browser: Browser | undefined
  try {
    const target = new URL(url)
    const origin = localOrigin.parse(target.origin)
    const path = pathName.parse(target.pathname)
    if (url !== origin + path && url !== origin) throw new Error()
    const examples = structuredClone(options.examples)
    if (!Array.isArray(examples) || examples.length < 2 || examples.length > 6) throw new Error()
    const names = Object.keys(examples[0]!)
    if (
      names.length < 1 ||
      names.length > 8 ||
      names.some((name) => !identifier.safeParse(name).success || sensitive(name))
    )
      throw new Error()
    for (const example of examples)
      validate(
        example,
        names.map((name) => ({ name, min: 1, max: 256 })),
      )
    const vectors = names.map((name) => examples.map((row) => row[name]))
    const rows = examples.map((row) => JSON.stringify(names.map((key) => row[key])))
    if (
      new Set(rows).size !== examples.length ||
      vectors.some((v) => new Set(v).size < 2) ||
      new Set(vectors.map((v) => JSON.stringify(v))).size !== names.length
    )
      throw new Error()
    browser = await launch()
    const onPost = () => {
      attempted = true
    }
    // Complete every read-only preview first, before any demonstration can submit.
    let common: Layout | undefined
    for (const sample of examples)
      common = (await visit(browser, origin, path, sample, onPost, common)).layout
    let receipt: Receipt | undefined
    for (const sample of examples) {
      const next = (await visit(browser, origin, path, sample, onPost, common, true)).receipt!
      if (receipt) {
        if (receipt.output !== next.output || receipt.receiptHash !== next.receiptHash)
          throw new Error()
        receipt.candidates = receipt.candidates.filter((name) => next.candidates.includes(name))
        if (!receipt.candidates.length) throw new Error()
      } else receipt = next
    }
    if (receipt?.candidates.length !== 1) throw new Error()
    const contract = journeyContract.parse({
      ...common,
      provider: 'journey',
      output: receipt.output,
      receiptHash: receipt.receiptHash,
      match: receipt.candidates[0],
      demonstrations: examples.length,
    })
    return { origin, path, contract }
  } catch {
    throw new ExecutionFailure(
      attempted
        ? 'OUTCOME_UNKNOWN: one or more teaching submissions were attempted. Inspect the application before retrying.'
        : 'PRECONDITION_FAILED: journey samples, site or preview are invalid. No POST sent.',
    )
  } finally {
    await browser?.close().catch(() => {})
  }
}

export function describeJourney(c: JourneyContract) {
  return (
    'Review ' +
    c.inputs.length +
    ' fields on a second page, submit once and check ' +
    c.match +
    ' on the receipt. Do not retry an uncertain write.'
  )
}

export async function runJourney(browser: Browser, tool: Capability, args: Values) {
  const { ExecutionFailure } = await import('../browser.js')
  let attempted = false
  try {
    const origin = localOrigin.parse(tool.origin)
    const path = pathName.parse(tool.path)
    const { provider, match, demonstrations, receiptHash, output, ...expected } =
      journeyContract.parse(tool.contract)
    if (path === expected.preview || path === expected.action) throw new Error()
    const values = structuredClone(args)
    validate(values, expected.inputs)
    const { receipt } = await visit(
      browser,
      origin,
      path,
      values,
      () => {
        attempted = true
      },
      expected,
      true,
    )
    if (
      !receipt ||
      receipt.output !== output ||
      receipt.receiptHash !== receiptHash ||
      !receipt.candidates.includes(match)
    )
      throw new Error()
    return { confirmed: values[match]! }
  } catch {
    throw new ExecutionFailure(
      attempted
        ? 'OUTCOME_UNKNOWN: final submission attempted. Inspect the application before retrying.'
        : 'PRECONDITION_FAILED: input, form or preview changed. No POST sent.',
    )
  }
}
