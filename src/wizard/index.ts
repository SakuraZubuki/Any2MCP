import { createHash } from 'node:crypto'
import { z } from 'zod'
import { localOrigin, pathName } from '../primitives.js'
import { fetchDocument, withPage, WidgetFailure } from '../widget/page.js'
import { parseExamples } from '../widget/index.js'
import {
  maxInputs,
  wizardText,
  wizardContract,
  type Step,
  type WizardContract,
} from './contract.js'
import { readStage, playStage, type Stage } from './dom.js'
import { search, result } from './search.js'

type Replay = (steps: Step[], input: Record<string, string>) => Promise<Stage | null>
async function session<T>(
  url: string,
  expected: string | undefined,
  work: (digest: string, replay: Replay) => Promise<T>,
) {
  const { launch, ExecutionFailure } = await import('../browser.js')
  try {
    const html = await fetchDocument(url)
    const digest = createHash('sha256').update(html).digest('hex')
    if (expected !== undefined && expected !== digest) throw new WidgetFailure('WIZARD_CHANGED')
    const browser = await launch()
    try {
      const deadline = performance.now() + 90000
      const replay: Replay = async (steps, input) => {
        if (performance.now() >= deadline) throw new WidgetFailure('WIZARD_BUDGET')
        return withPage(
          browser,
          { url, html },
          async (page) => {
            let stage = await readStage(page)
            for (const step of steps) {
              if (
                stage.digest !== step.digest ||
                stage.fields.length !== step.fields.length ||
                stage.buttons !== step.buttons
              )
                throw new WidgetFailure('WIZARD_CHANGED')
              const next = await playStage(
                page,
                stage,
                step.fields.map((k) => input[k]!),
                step.button,
              )
              if (!next) return null
              stage = next
            }
            return stage
          },
          10000,
        )
      }
      return await work(digest, replay)
    } finally {
      await browser.close().catch(() => {})
    }
  } catch (error) {
    throw new ExecutionFailure(
      error instanceof WidgetFailure
        ? error.message.replace(/^WIDGET_/, 'WIZARD_')
        : 'WIZARD_FAILED',
    )
  }
}

// Validate all declarations and training sets before any source in a batch runs.
export function prepareWizard(url: string, raw: unknown, expectedDigest?: string) {
  let origin: string, path: string
  try {
    const target = new URL(url)
    origin = localOrigin.parse(target.origin)
    path = pathName.parse(target.pathname)
    if (url !== origin && url !== origin + path) throw new Error()
  } catch {
    throw new Error('WIZARD_TARGET')
  }
  const samples = (() => {
    try {
      const rows = parseExamples(raw, maxInputs)
      for (const { input, expected } of [...rows.training, ...rows.heldOut]) {
        if (
          expected.length > 4096 ||
          Object.values(input).some((v) => !wizardText.safeParse(v).success)
        )
          throw new Error()
      }
      return rows
    } catch {
      throw new Error('WIZARD_EXAMPLES')
    }
  })()
  return () =>
    session(origin + path, expectedDigest, async (documentDigest, replay) => {
      const initial = await replay([], {})
      if (!initial || !initial.buttons) throw new WidgetFailure('WIZARD_LAYOUT')
      const route = await search(initial, samples, replay)
      const contract = wizardContract.parse({
        provider: 'wizard',
        documentDigest,
        ...route,
        training: samples.training.length,
        heldOut: samples.heldOut.length,
        inputs: samples.keys.map((name) => ({ name, min: 1, max: 256 })),
        outputs: [{ name: 'result', min: 1, max: 4096 }],
      })
      return { origin, path, contract }
    })
}

export async function discoverWizard(url: string, raw: unknown, expectedDigest?: string) {
  return prepareWizard(url, raw, expectedDigest)()
}

export async function runWizard(
  origin: string,
  path: string,
  contract: WizardContract,
  args: Record<string, string>,
) {
  const { ExecutionFailure } = await import('../browser.js')
  const c = wizardContract.parse(contract)
  const input = z
    .strictObject(Object.fromEntries(c.inputs.map((f) => [f.name, wizardText])))
    .safeParse(args)
  if (!input.success) throw new ExecutionFailure('WIZARD_INPUT')
  return session(
    localOrigin.parse(origin) + pathName.parse(path),
    c.documentDigest,
    async (_, replay) => {
      const stage = await replay(c.steps, input.data)
      if (!stage) throw new WidgetFailure('WIZARD_INPUT')
      const value = result(c, stage)
      if (value === undefined) throw new WidgetFailure('WIZARD_RESULT')
      return { result: value }
    },
  )
}
