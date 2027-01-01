import { VERSION } from '../version.js'
import { digitForLabel, keyForLabel } from './desktop-keypad.js'
import type { Candidate } from './desktop.js'
import type { Relation } from './desktop-relation.js'
import { validateTaskExamples } from './desktop-task.js'
import { suggestControls } from './desktop-task-suggest.js'
import { hash, type DesktopSource, type DesktopTask } from './local.js'

export type Discovery = Extract<DesktopTask, { discover: true }>
type Group = NonNullable<ReturnType<typeof suggestControls>>
export type TaskProposal = Group & { approval: string }

function operations(r: Relation): string[] {
  return 'arg' in r ? [] : [...operations(r.left), r.op, ...operations(r.right)]
}

function keypad(presses: Candidate[], task: Discovery, relation: Relation): Group | undefined {
  const digits = new Set(
    task.training.flatMap((row) => Object.values(row.input).join('').split('')),
  )
  const required = [...digits].sort().concat([...new Set(operations(relation))], '=')
  const controls: Group['controls'] = []
  for (const key of required) {
    const buttons = presses.filter((c) => keyForLabel(c.control.label) === key)
    if (buttons.length !== 1) return
    const { name, title } = buttons[0]!
    controls.push({
      name,
      title,
      reason: digits.has(key) ? 'training-digit' : key === '=' ? 'finish' : 'integer-operation',
    })
  }
  return { controls, finish: controls.at(-1)!.name }
}

// The challenge is sealed into the review but cannot nominate a control.
// A proposal never grants access to the rest of the visible window.
export function proposeTask(
  { file, digest, linux, image, menus }: DesktopSource,
  windowApproval: string,
  candidates: Candidate[],
  task: Discovery,
): TaskProposal | null {
  const relation = validateTaskExamples(task)
  const presses = candidates.filter((c) => c.control.kind === 'press' && !c.control.groups?.length)
  const digits = presses.map((c) => digitForLabel(c.control.label)).filter(Boolean)
  const hasKeypad = new Set(digits).size === 10
  if (relation && hasKeypad && digits.length !== 10) return null
  const group =
    relation && hasKeypad
      ? keypad(presses, task, relation)
      : suggestControls(candidates, task.training, task.name)
  if (!group || !group.controls.length || group.controls.length > 16) return null
  const approval = hash(
    JSON.stringify({
      engine: VERSION,
      file,
      digest,
      linux,
      image,
      menus,
      windowApproval,
      task,
      group,
    }),
  )
  return { ...group, approval }
}
