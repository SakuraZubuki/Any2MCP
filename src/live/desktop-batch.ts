import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import type { Candidate } from './desktop.js'
import { calibrateEffects, effectName } from './desktop-effects.js'
import { calibrateForm } from './desktop-form.js'
import { ensureDesktop as check } from './desktop-host.js'
import { keypadPlans, operationTests } from './desktop-operations.js'
import { calibrateOperations, taskSession, type TaskBinding } from './desktop-task.js'
import { windowSuggestions, type WindowPlan } from './local.js'
import type { LiveApp } from './types.js'

function scope(b: TaskBinding, plan: WindowPlan, candidates: Candidate[]) {
  // Shared controls can have a different position in each plan. Resolve
  // their original slots once, before any application is exercised.
  const indices = plan.tools.map((name) => b.actions.indexOf(name))
  const selected = plan.tools.map((name, i) => {
    const matches = candidates.filter((c) => c.name === name)
    check(indices[i]! >= 0 && matches.length === 1, 'BATCH_SCOPE')
    return matches[0]!
  })
  const binding: TaskBinding = {
    ...b,
    actions: plan.tools,
    finish: plan.kind === 'keypad' ? plan.tools.at(-1) : undefined,
    locate: (view, i) => (indices[i] === undefined ? undefined : b.locate(view, indices[i])),
  }
  if (plan.kind === 'keypad') {
    const keys = keypadPlans(selected)
    check(
      keys.length === 1 && keys[0]!.name === plan.name && same(keys[0]!.tools, plan.tools),
      'BATCH_SCOPE',
    )
  } else if (plan.kind === 'effect') {
    check(plan.name === effectName(plan.tools.at(-1)!), 'BATCH_SCOPE')
  } else {
    check(
      plan.name.startsWith('desktop_form_') && candidates.some((c) => c.name === plan.result),
      'BATCH_SCOPE',
    )
  }
  return { plan, binding, selected }
}

export async function learnDesktopBatch(
  b: TaskBinding,
  plans: WindowPlan[],
  candidates: Candidate[],
  expected?: Record<string, unknown>,
): Promise<LiveApp> {
  const parsed = windowSuggestions.shape.plans.safeParse(plans)
  check(
    parsed.success &&
      b.actions.length <= 16 &&
      same([...new Set(parsed.data.flatMap((p) => p.tools))], b.actions),
    'BATCH_SCOPE',
  )
  const scopes = parsed.data.map((plan) => scope(b, plan, candidates))
  // Never turn a missing or malformed proof on reconnect into a new trial.
  const saved =
    expected === undefined
      ? undefined
      : z.array(z.record(z.string(), z.unknown())).length(scopes.length).safeParse(expected?.batch)
  if (saved) check(saved.success, 'BATCH_PROOF')

  const tasks = []
  const batch = []
  for (const [i, { plan, binding, selected }] of scopes.entries()) {
    const prior = saved?.data?.[i]
    const calibrated = await calibrate(binding, plan, selected, prior)
    check(
      calibrated.tasks.length === 1 && calibrated.tasks[0]!.proof.name === plan.name,
      'BATCH_UNVERIFIED',
    )
    tasks.push(calibrated.tasks[0]!)
    batch.push(calibrated.identity)
  }
  if (expected) check(same(expected.batch, batch), 'BATCH_PROOF')
  return taskSession(b, tasks, { batch }, !!expected)
}

async function calibrate(
  binding: TaskBinding,
  plan: WindowPlan,
  selected: Candidate[],
  prior?: Record<string, unknown>,
) {
  if (plan.kind === 'form') return calibrateForm(binding, plan.result!, prior, plan.name)
  if (plan.kind === 'keypad') {
    const tests = operationTests({ kind: 'keypad', controls: [], finish: binding.finish }, selected)
    check(tests.length === 1, 'BATCH_SCOPE')
    return calibrateOperations(binding, tests, prior)
  }
  const result = await calibrateEffects(binding, prior)
  const operations = result.identity.effects.operations
  // A requested selection must really be a prerequisite of the transform.
  // A shorter working path or two independent effects cannot replace it.
  check(
    operations.length === 1 &&
      same(
        operations[0]!.plan.steps.map((s) => s.tool),
        plan.tools,
      ),
    'BATCH_UNVERIFIED',
  )
  return result
}
