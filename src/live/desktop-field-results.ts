import { isDeepStrictEqual as same } from 'node:util'
import { batchEvidence } from './desktop-batch-proof.js'
import { verifyEffectContracts } from './desktop-effects.js'
import { effectArgument, effectSamples } from './desktop-effect-samples.js'
import { formContract, parameters } from './desktop-form.js'
import { ensureDesktop as check, type DesktopControl } from './desktop-host.js'
import { operationTests } from './desktop-operations.js'
import { checkedResultSource } from './desktop-result-probes.js'
import { verifyPriorSuggestions } from './desktop-suggestions.js'
import { taskReader, verifyTaskContract } from './desktop-task.js'
import type { Candidate } from './desktop.js'
import { hash } from './local.js'
import { describe, type Manifest } from './manifest.js'

type Sample = { input: Record<string, string>; outputSha256: string }
type FieldProbe = { mode: 'task'; tool: string; samples: [Sample, Sample] }
type Trial = { input: Sample['input']; output: string }
const scope = 'COMPOSE_SOURCE'
const field = (c: DesktopControl) => ['text', 'range', 'multiline'].includes(c.kind)
const spec = (c: Candidate): DesktopControl => ({ ...c.control, disabled: false })

// Ranges have a private starting value. Its only effect on the ordered
// sample triple is whether it is an endpoint or falls into one of the four
// gaps between samples. Never use a hypothetical starting value as input.
function checkSamples(c: DesktopControl, values: string[]) {
  const schema = effectArgument(c)
  check(values.length === 3 && values.every((v) => schema.safeParse(v).success), scope)
  const starts =
    c.kind === 'range'
      ? [c.min!, c.min! + 1, ...values.map((v) => Number(v) + 1)]
          .filter((v) => v <= c.max!)
          .map(String)
      : ['']
  check(
    starts.some((value) => same(effectSamples({ ...c, value }), values)),
    scope,
  )
}

function pair(tool: string, trials: Trial[]): FieldProbe {
  const last = trials.at(-1)!
  // A joint challenge can coincide with the baseline. In that case use
  // the earliest individually varied trial with a distinct observed result.
  const first = trials.find((t) => t.output !== last.output && !same(t.input, last.input))
  check(first && first.output !== hash('') && last.output !== hash(''), scope)
  const sample = ({ input, output }: Trial): Sample => ({ input, outputSha256: output })
  return { mode: 'task', tool, samples: [sample(first), sample(last)] }
}

async function collect(first: Manifest) {
  const { base, source, identity, actions, initial, candidates, chosen, selected } =
    checkedResultSource(first)
  const contracts = [taskReader()]
  const probes: FieldProbe[] = []
  const isField = (name: string) => candidates.some((c) => c.name === name && field(spec(c)))

  function form(inputs: Candidate[], channel: string, proof: unknown, approvedName?: string) {
    const tools = inputs.map((c) => c.name)
    const button = inputs.at(-1)?.control.kind === 'press'
    const fields = (button ? inputs.slice(0, -1) : inputs).map(spec)
    check(isField(channel) && fields.every(field), scope)
    const keys = parameters(tools.slice(0, fields.length))
    const contract = formContract(keys, fields, button, channel, approvedName)
    const observed = batchEvidence(
      { kind: 'form', result: channel, name: contract.name, tools },
      proof,
      initial,
    )
    check('form' in observed, scope)
    const trials = observed.form.trials
    for (const [i, k] of keys.entries()) {
      const values = [trials[0]!, trials[2 * (i + 1)]!, trials.at(-1)!].map((t) => t.input[k]!)
      checkSamples(fields[i]!, [...values.slice(3 - i), ...values.slice(0, 3 - i)])
    }
    contracts.push(contract)
    probes.push(pair(contract.name, trials))
  }

  async function effects(inputs: Candidate[], proof: unknown) {
    const tools = inputs.map((c) => c.name)
    const controls = inputs.map(spec)
    const records = await verifyEffectContracts(tools, controls, initial, proof)
    const c = controls.find(field)
    check(c, scope)
    for (const { contract, trials } of records) {
      checkSamples(
        c,
        trials.map((t) => t.input),
      )
      contracts.push(contract)
      probes.push(
        pair(
          contract.name,
          trials.map((t) => ({ input: { value: t.input }, output: t.output })),
        ),
      )
    }
  }

  if (source.suggestions) {
    const { plans } = source.suggestions
    const batch = identity.batch
    check(
      Array.isArray(batch) &&
        batch.length === plans.length &&
        same(identity, { ...base, suggestions: source.suggestions, batch }),
      scope,
    )
    verifyPriorSuggestions(source, candidates, first.engine)
    for (const [i, plan] of plans.entries()) {
      const controls = plan.tools.map((name) => chosen.find((c) => c.name === name)!)
      const proof = batch[i]
      check(proof && typeof proof === 'object' && !Array.isArray(proof), scope)
      if (plan.kind === 'form') {
        form(controls, plan.result!, proof, plan.name)
        continue
      }
      const observed = batchEvidence(plan, proof, initial)
      if ('effects' in observed) {
        await effects(controls, proof.effects)
        continue
      }
      check('operations' in observed && Array.isArray(proof.operations), scope)
      const finish = plan.tools.at(-1)
      const tests = operationTests({ kind: 'keypad', controls: [], finish }, controls)
      check(tests.length === 1, scope)
      const test = tests[0]!
      const { contract } = await verifyTaskContract(
        controls,
        initial,
        finish,
        test.lesson,
        proof.operations[0],
        test,
      )
      const op = observed.operations[0]!
      check(
        op.proofs.every(([a]) =>
          a!.matches.every((k) => k === 'equation' || k.startsWith('line:') || isField(k)),
        ),
        scope,
      )
      contracts.push(contract)
      probes.push(
        pair(
          contract.name,
          op.inputs.map((input, j) => ({ input, output: op.proofs[j]![0]!.output })),
        ),
      )
    }
  } else if (source.formResult) {
    check(same(identity, { ...base, form: identity.form }), scope)
    form(chosen, source.formResult, { form: identity.form })
  } else {
    check(
      source.discoverEffects &&
        same(selected, [...selected].sort()) &&
        same(identity, { ...base, effects: identity.effects }),
      scope,
    )
    await effects(chosen, identity.effects)
  }
  check(same(actions, describe({ tools: contracts })), scope)
  return probes
}

export async function fieldProbes(first: Manifest): Promise<FieldProbe[]> {
  try {
    return await collect(first)
  } catch {
    check(false, scope)
  }
}
