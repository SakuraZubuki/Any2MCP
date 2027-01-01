import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { VERSION } from '../version.js'
import { ensureDesktop as check, type DesktopControl, type DesktopView } from './desktop-host.js'
import { type Candidate, locate } from './desktop.js'
import type { TaskBinding } from './desktop-task.js'
import { suitableForTrial } from './desktop-task-suggest.js'
import { choiceRow } from './desktop-choice.js'
import { keyForLabel } from './desktop-keypad.js'
import { effectSamples } from './desktop-effect-samples.js'
import { hash } from './local.js'
import type { LiveApp, LiveTool } from './types.js'

type Value = number | boolean
export type Setting = Pick<Candidate, 'name' | 'title'> & { tool: string } & (
    | { kind: 'integer'; min: number; max: number; initial: number; samples: number[] }
    | { kind: 'boolean'; initial: boolean; samples: boolean[] }
  )
export type SettingsProposal = { approval: string; controls: Setting[] }

const stamp = (v: unknown) => hash(JSON.stringify(v))

// The application must expose the actual state. Never infer it from a
// caption, a click acknowledgement or an unrelated change in the window.
function setting(c: DesktopControl) {
  if (c.disabled || c.selected !== undefined) return
  if (c.kind === 'check' || (c.kind === 'press' && c.role === 'TOGGLE_BUTTON')) {
    if (typeof c.value !== 'boolean') return
    return { kind: 'boolean' as const, initial: c.value, samples: [!c.value] }
  }
  if (c.kind !== 'range' || Object.is(Number(c.value), -0)) return
  try {
    const values = effectSamples(c).map(Number)
    return {
      kind: 'integer' as const,
      min: c.min!,
      max: c.max!,
      initial: Number(c.value),
      samples: [values[0]!, values[2]!],
    }
  } catch (e) {
    if (e instanceof Error && e.message === 'DESKTOP_EFFECT_SCOPE') return
    throw e
  }
}

export function settingFor(
  c: DesktopControl,
  { name, title }: Candidate,
  candidates: Candidate[],
): Setting | null | undefined {
  const state = setting(c)
  if (!state) return
  // A row of calculator keys may consist entirely of toggle buttons.
  if (
    !suitableForTrial(title) ||
    (c.kind === 'press' && /\bmenu\b|菜单|選單|打开|開啟|儲存/iu.test(title.normalize('NFKC'))) ||
    keyForLabel(c.label) !== undefined ||
    !/\p{L}.*\p{L}/u.test(c.label) ||
    /[›\p{Zl}\p{Zp}]/u.test(c.label)
  )
    return null
  const tool = name.replace(/^desktop_press_/, 'desktop_set_')
  if (
    !/^desktop_set_[a-z0-9_]{1,51}$/.test(tool) ||
    candidates.some((item) => item.name === tool && item.name !== name)
  )
    return null
  return { name, title, tool, ...state }
}

export function proposeSettings(
  view: DesktopView,
  window: string,
  candidates: Candidate[],
  scope?: string[],
): SettingsProposal | null {
  const controls: Setting[] = []
  if (view.menus !== undefined || view.controls.some((c) => c.kind === 'menu')) return null
  // During review, only previously approved controls can participate.
  // Keep their order even when their paths in the new window have moved.
  const pool = scope
    ? scope.flatMap((name) => candidates.filter((c) => c.name === name))
    : candidates
  for (const item of pool) {
    const c = locate(view, item.control)
    if (!c || choiceRow(view, c)) continue
    const state = settingFor(c, item, candidates)
    if (state === undefined || (state === null && scope)) continue
    if (!state || controls.some((s) => s.tool === state.tool)) return null
    controls.push(state)
  }
  if (!controls.length || controls.length > 8) return null
  return settingsProposal(window, controls)
}

export function settingsProposal(
  window: string,
  controls: Setting[],
  engine = VERSION,
): SettingsProposal {
  return { approval: stamp([engine, 'settings', window, controls]), controls }
}

function schema(s: Setting) {
  return s.kind === 'integer' ? z.int().min(s.min).max(s.max) : z.boolean()
}

// Construct the only permitted transition from the previous full view.
// Retain the exact numeric rendering used by this bridge (e.g. "12.0").
function changed(before: DesktopView, index: number, value: Value): DesktopView {
  const current = before.controls[index]!
  const next =
    typeof value === 'boolean'
      ? value
      : String(value) + (String(current.value).match(/\.0+$/)?.[0] ?? '')
  return {
    ...before,
    controls: before.controls.map((c, i) => (i === index ? { ...c, value: next } : c)),
  }
}

export async function learnSettings(
  b: TaskBinding,
  proposal: SettingsProposal,
  expected?: Record<string, unknown>,
): Promise<LiveApp> {
  const { controls } = proposal
  check(
    same(
      controls.map((c) => c.name),
      b.actions,
    ),
    'SETTINGS_SCOPE',
  )
  const indexes = controls.map((_, i) => {
    const field = b.locate(b.start, i)
    check(field, 'SETTINGS_SCOPE')
    const index = b.start.controls.indexOf(field)
    check(index >= 0, 'SETTINGS_SCOPE')
    return index
  })
  const initial = stamp(b.start)
  const evidence = {
    repeats: 2,
    trials: controls.map(({ tool, initial: value, samples }, i) => ({
      tool,
      initial: value,
      samples,
      states: [
        initial,
        ...samples.map((sample) => stamp(changed(b.start, indexes[i]!, sample))),
        initial,
      ],
    })),
  }
  async function write(before: DesktopView, i: number, value: Value) {
    const target = b.locate(before, i)
    const slot = indexes[i]!
    check(target && target === before.controls[slot] && !target.disabled, 'SETTINGS_CHANGED')
    const want = changed(before, slot, value)
    check(!same(before, want), 'SETTINGS_VALUE')
    const { after, applied } = await b.perform(
      before,
      target,
      target.kind === 'press' ? undefined : value,
    )
    check(applied && same(after, want) && same(await b.read(), after), 'SETTINGS_READBACK')
    return after
  }
  if (expected) {
    // A live connection only checks sealed evidence. It must never repeat
    // the discovery writes, including when evidence is incomplete.
    check(
      same(expected.settingsProposal, proposal) && same(expected.settingsEvidence, evidence),
      'SETTINGS_PROOF',
    )
  } else {
    for (let pass = 0; pass < evidence.repeats; pass++) {
      let view = pass === 0 ? await b.read() : await b.next()
      check(same(view, b.start), 'SETTINGS_CHANGED')
      for (const [i, s] of controls.entries()) {
        const observed = [stamp(view)]
        for (const v of [...s.samples, s.initial]) {
          view = await write(view, i, v)
          observed.push(stamp(view))
        }
        check(same(view, b.start) && same(observed, evidence.trials[i]!.states), 'SETTINGS_RESTORE')
      }
    }
  }
  let last = b.start
  let busy = false,
    closed = false
  async function close() {
    if (!closed) {
      closed = true
      await b.close()
    }
  }
  async function run(index?: number, value?: Value) {
    check(!busy && !closed, 'SESSION')
    busy = true
    try {
      const before = await b.read()
      check(same(before, last), 'SETTINGS_CHANGED')
      const edit = index !== undefined && value !== undefined
      const applied = edit && !same(before, changed(before, indexes[index]!, value))
      if (applied) last = await write(before, index, value)
      return {
        ...(edit ? { applied, ...(!applied ? { reason: 'Already set.' } : {}) } : {}),
        title: last.title,
        text: '',
        controls: controls.map(({ title, tool, kind }, i) => ({
          label: title,
          tool,
          kind: kind === 'integer' ? 'range' : 'check',
          value: last.controls[indexes[i]!]!.value,
        })),
      }
    } catch (error) {
      await close()
      throw error
    } finally {
      busy = false
    }
  }
  return {
    identity: { settingsProposal: proposal, settingsEvidence: evidence },
    close,
    tools: settingContracts(controls).map((tool, index) => ({
      ...tool,
      run: async (input) => {
        const parsed = z.strictObject(tool.inputSchema).safeParse(input)
        check(parsed.success, 'INPUT')
        return index ? run(index - 1, parsed.data.value as Value) : run()
      },
    })),
  }
}

// Use the same parameter contract for publication and upgrade checks.
export function settingContracts(controls: Setting[]): Omit<LiveTool, 'run'>[] {
  return [
    {
      name: 'desktop_read',
      description: 'Read the verified settings in the current desktop window.',
      inputSchema: {},
      mutates: false,
    },
    ...controls.map((s) => ({
      name: s.tool,
      description:
        'Set ' +
        JSON.stringify(s.title) +
        ' in this window. Returns the observed settings. Repeating the same value makes no change.',
      inputSchema: { value: schema(s) },
      mutates: true,
    })),
  ]
}
