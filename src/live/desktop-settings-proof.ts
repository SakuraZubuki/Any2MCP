import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { digest } from '../generate/project.js'
import { VERSION } from '../version.js'
import { control, ensureDesktop as check } from './desktop-host.js'
import { settingFor, settingsProposal, type SettingsProposal } from './desktop-settings.js'
import { uniqueCandidates, windowCandidate } from './desktop-suggestions.js'
import { desktopSource, priorStateEngines, type DesktopSource } from './local.js'

// Read just the per-control observations. Recompute the approved samples
// and the rest of each trial without reopening the application.
const observations = z.object({
  initial: digest,
  candidates: z.array(windowCandidate).max(64),
  settingsProposal: z.object({
    controls: z
      .array(z.object({ initial: z.union([z.int(), z.boolean()]) }))
      .min(1)
      .max(8),
  }),
  settingsEvidence: z.object({
    trials: z
      .array(z.object({ states: z.array(digest).min(3).max(4) }))
      .min(1)
      .max(8),
  }),
})

export function priorSettings(
  engine: string,
  source: DesktopSource,
  identity: Record<string, unknown>,
): SettingsProposal {
  try {
    const { approval, selected, settingsApproval, retainedFrom } = desktopSource.parse(source)
    const {
      candidates,
      initial,
      settingsProposal: recorded,
      settingsEvidence,
    } = observations.parse(identity)
    const legacy = engine === '0.57.0'
    check(
      (legacy
        ? !retainedFrom
        : ['0.58.0', '0.59.0', ...priorStateEngines, VERSION].includes(engine)) &&
        approval &&
        approval === identity.approval &&
        settingsApproval &&
        selected &&
        selected.length === recorded.controls.length &&
        selected.length === settingsEvidence.trials.length &&
        identity.menus === undefined &&
        identity.trials === undefined &&
        uniqueCandidates(candidates) &&
        !candidates.some((c) => c.control.kind === 'menu') &&
        (!legacy ||
          same(
            selected,
            candidates.map((c) => c.name).filter((name) => selected.includes(name)),
          )),
      'REVIEW_PROOF',
    )
    const controls = selected.map((name, i) => {
      const candidate = candidates.find((c) => c.name === name)
      check(candidate, 'REVIEW_PROOF')
      const value = recorded.controls[i]!.initial
      const field = control.parse({
        ...candidate.control,
        disabled: false,
        value: typeof value === 'number' ? String(value) : value,
      })
      const setting = settingFor(field, candidate, candidates)
      check(
        setting && name.startsWith(field.kind === 'press' ? 'desktop_press_' : 'desktop_set_'),
        'REVIEW_PROOF',
      )
      return setting
    })
    // Use the original property order covered by the approval digest.
    const proposal = identity.settingsProposal as SettingsProposal
    check(
      same(proposal, { approval: settingsApproval, controls }) &&
        settingsProposal(approval, proposal.controls, engine).approval === settingsApproval,
      'REVIEW_PROOF',
    )
    const trials = controls.map(({ tool, initial: value, samples }, i) => {
      const { states } = settingsEvidence.trials[i]!
      check(
        states.length === samples.length + 2 &&
          states[0] === initial &&
          states.at(-1) === initial &&
          new Set(states).size === states.length - 1,
        'REVIEW_PROOF',
      )
      return { tool, initial: value, samples, states }
    })
    check(same(identity.settingsEvidence, { repeats: 2, trials }), 'REVIEW_PROOF')
    return proposal
  } catch {
    throw Error('DESKTOP_REVIEW_PROOF')
  }
}
