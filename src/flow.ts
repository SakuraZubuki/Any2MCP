import type { Browser, Page } from 'playwright-core'
import { z } from 'zod'
import { flowProbe } from './flow-dom.js'
import { flow, receiptTags, type FlowInput } from './flow-contract.js'
import { ensureVacant, learned, strings, type Capability } from './capability.js'
import { identifier, localOrigin, pathName } from './primitives.js'
import { ExecutionFailure, withPage } from './browser.js'

export type FlowDemo = {
  url: string
  name: string
  directory?: string
  examples?: number
  reload?: boolean
}
type Example = { post: string | null } & Awaited<ReturnType<ReturnType<typeof flowProbe>['read']>>

function same(a: unknown, b: unknown) {
  return JSON.stringify(a) === JSON.stringify(b)
}
function align(samples: Example[], reload: boolean) {
  const first = samples[0]!
  let candidates = first.matches
  for (const current of samples.slice(1)) {
    if (
      !same(first.steps, current.steps) ||
      !same(first.inputs, current.inputs) ||
      first.tag !== current.tag ||
      first.post !== current.post
    )
      throw new Error('Demonstrations have different steps or fields. No tool created.')
    candidates = candidates.filter((key) => current.matches.includes(key))
  }
  if (candidates.length !== 1) throw new Error('No unique result binding. Use distinct examples.')
  return flow.parse({
    provider: 'flow',
    inputs: first.inputs,
    steps: first.steps,
    post: first.post,
    demonstrations: samples.length,
    result: { tag: first.tag, match: candidates[0], reload },
  })
}

function readReceipt(page: Page, tag: string, expected: string) {
  return page.waitForFunction(
    ({ tag, expected }) =>
      Array.from(document.getElementsByTagName(tag)).filter(
        (el) =>
          !!el.getClientRects().length &&
          getComputedStyle(el).visibility === 'visible' &&
          el.textContent === expected,
      ).length === 1,
    { tag, expected },
    { timeout: 4000 },
  )
}
function target(page: Page, input: FlowInput) {
  if (input.locator === 'name') return page.locator(input.kind + '[name="' + input.name + '"]')
  if (input.locator === 'placeholder') return page.getByPlaceholder(input.caption, { exact: true })
  return page.getByLabel(input.caption, { exact: true })
}
export async function teachFlow(
  browser: Browser,
  options: FlowDemo,
  demonstrate?: (page: Page, index: number) => Promise<void>,
) {
  const url = new URL(options.url)
  const origin = localOrigin.parse(url.origin),
    path = pathName.parse(url.pathname)
  if (url.href !== origin + path) throw new Error('Use a plain local URL')
  const name = identifier.parse(options.name)
  const examples = z
    .number()
    .int()
    .min(1)
    .max(8)
    .parse(options.examples ?? 1)
  if (options.directory) await ensureVacant(options.directory, name)
  const samples: Example[] = []
  for (let i = 0; i < examples; i++) {
    let post: string | null = null
    let denied = false
    function allowPost(dest: URL) {
      if (
        post !== null ||
        dest.origin !== origin ||
        dest.href !== origin + dest.pathname ||
        !pathName.safeParse(dest.pathname).success
      ) {
        denied = true
        return false
      }
      post = dest.pathname
      return true
    }
    const sample = await withPage(
      browser,
      origin,
      path,
      async (page) => {
        const handle = await page.evaluateHandle(flowProbe, { record: true, tags: receiptTags })
        if (demonstrate) await demonstrate(page, i)
        else
          console.error(
            'Example ' +
              (i + 1) +
              '/' +
              examples +
              '. Perform the task once. Shift-click the new result text matching a field. Actions are real.',
          )
        const current = await handle.evaluate((probe) => probe.read())
        if (page.url().split('#')[0] !== origin + path) throw new Error('The page navigated')
        if (options.reload) {
          const result = await handle.evaluate((probe) => probe.receipt())
          await page.reload({ waitUntil: 'domcontentloaded' })
          await readReceipt(page, current.tag, result)
        }
        if (denied) throw new Error('Demonstration exceeded the single-write boundary')
        return { ...current, post }
      },
      { allowHash: true, allowPost },
    )
    samples.push(sample)
  }
  return learned({ origin, path, name, contract: align(samples, !!options.reload) })
}

export async function replayFlow(
  browser: Browser,
  tool: Capability,
  input: Record<string, string>,
) {
  const spec = tool.contract
  if (spec.provider !== 'flow') throw new Error('Wrong provider')
  const args = strings(spec.inputs).parse(input)
  const expected = args[spec.result.match]!
  const specPost = spec.post
  const fields = new Map(spec.inputs.map((f) => [f.name, f]))
  let touched = false,
    armed = false,
    posts = 0,
    denied = false
  function allowPost(dest: URL) {
    if (armed && posts === 0 && specPost && dest.href === tool.origin + specPost) {
      posts++
      return true
    }
    denied = true
    return false
  }
  try {
    return await withPage(
      browser,
      tool.origin,
      tool.path,
      async (page) => {
        const probe = await page.evaluateHandle(flowProbe, { record: false, tags: receiptTags })
        for (const [index, step] of spec.steps.entries()) {
          if (denied || page.url().split('#')[0] !== tool.origin + tool.path)
            throw new Error('Page changed')
          const final = index === spec.steps.length - 1
          const field = step.action === 'click' ? undefined : fields.get(step.name)!
          const el =
            step.action === 'click'
              ? page.getByRole('button', { name: step.button, exact: true })
              : target(page, field!)
          await el.waitFor({ state: 'visible' })
          if (step.action === 'click') {
            await el.click({ trial: true })
            if (!same(step, await el.evaluate((e, p) => p.click(e), probe)))
              throw new Error('Button changed')
          } else if (!same(field, await el.evaluate((e, p) => p.field(e), probe)))
            throw new Error('Control changed')
          if (final) {
            if (
              await probe.evaluate((p, { tag, expected }) => p.count(tag, expected), {
                tag: spec.result.tag,
                expected,
              })
            )
              throw new Error('Result already visible')
            armed = true
          }
          if (step.action === 'set') {
            const value = args[step.name]!
            if (!value.trim() || (field!.kind === 'input' && /[\r\n]/.test(value)))
              throw new Error('Invalid text')
            if (field!.kind === 'select') await el.selectOption({ value })
            else await el.fill(value)
            if ((await el.inputValue()) !== value) throw new Error('Field changed')
          } else {
            if (step.action === 'enter' && (await el.inputValue()) !== args[step.name])
              throw new Error('Field changed')
            touched = true
            if (step.action === 'click') await el.click()
            else await el.press('Enter')
          }
        }
        await readReceipt(page, spec.result.tag, expected)
        armed = false
        if (spec.result.reload) {
          await page.reload({ waitUntil: 'domcontentloaded' })
          await readReceipt(page, spec.result.tag, expected)
        }
        if (
          denied ||
          (specPost !== null && posts !== 1) ||
          page.url().split('#')[0] !== tool.origin + tool.path
        )
          throw new Error('Unexpected request or navigation')
        return { confirmed: expected }
      },
      { allowHash: true, allowPost },
    )
  } catch {
    throw new ExecutionFailure(
      touched
        ? 'OUTCOME_UNKNOWN: a step was attempted. Inspect the application before retrying.'
        : 'PRECONDITION_FAILED: controls, values or destination changed. Stopped before the first button or Enter.',
    )
  }
}
