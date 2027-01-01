import { isDeepStrictEqual as same } from 'node:util'
import type { Candidate } from './desktop.js'
import type { DesktopView } from './desktop-host.js'

type Choice = { name: string; title: string; reason: string }
type Control = DesktopView['controls'][number]
type Rule = [RegExp, string]

// Match whole captions in a narrow set of editing submenus. The captions
// nominate trials, never operations. In particular the caret may be at either end.
const lines: Rule[] = [
  [/^Duplicate Line(?: or Selection| \/ Selection)?$/i, '试验重复当前行'],
  [/^(?:Increase Indent|增加缩进|增加縮排)$/i, '试验行首缩进'],
  [/^Strip Trailing Spaces$/i, '试验行尾空白处理'],
  [/^(?:Move )?(?:One )?Line(?:\(s\))? Up$/i, '试验向上移动行'],
  [/^(?:Move )?(?:One )?Line(?:\(s\))? Down$/i, '试验向下移动行'],
]
const cases: Rule[] = [
  [/^(?:Toggle Case(?: of Selection)?|切换大小写|切換大小寫)$/i, '试验选区大小写切换'],
  [
    /^(?:(?:All |To )?Upper ?Case|(?:转换为|转为|全部)?大写|(?:轉換為|轉為|全部)?大寫)$/i,
    '试验选区转大写',
  ],
  [
    /^(?:(?:All |To )?Lower ?Case|(?:转换为|转为|全部)?小写|(?:轉換為|轉為|全部)?小寫)$/i,
    '试验选区转小写',
  ],
  [/^(?:Invert Case|To Opposite Case|反转大小写|反轉大小寫)$/i, '试验逐字母反转大小写'],
]
const select: Rule = [/^(?:Select All|全选|全選|全部選取|全部选中|选择全部)$/i, '检查能否选中全文']
const rules = [...lines, select, ...cases]
const editor =
  /^(?:Document|Text|Editor|Text Area|Document Text|文档|文本|文本区|文字|文字區|编辑器|編輯器)$/i
const roots = ['Edit', '编辑', '編輯']
const submenu =
  /^(?:Commands|Format|Convert|Move|Change Case|命令|格式|转换|轉換|移动|移動|(?:更改|变更)?大小写|(?:更改|變更)?大小寫|大小写转换|大小寫轉換)$/
// Ignore one terminal mnemonic for matching only. Keep the exact path,
// including its accelerator, in every grant, trial and displayed title.
const caption = (s: string) => s.replace(/ ?(?:\([&_][A-Za-z]\)|（[&_][A-Za-z]）)$/, '')
const canonical = (s: string) => s.normalize('NFKC').toLowerCase()
const title = (c: Control) => [...(c.groups ?? []), c.label].join(' › ')

export function isBlankEditor(doc: Control) {
  return (
    doc.kind === 'multiline' &&
    !doc.disabled &&
    doc.value === '' &&
    doc.selected === undefined &&
    ['TEXT', 'ENTRY', 'AXTextArea'].includes(doc.role) &&
    editor.test(doc.label) &&
    !doc.groups?.some((g) => !editor.test(g))
  )
}

export function editorMenu({ menus, controls }: DesktopView): string | undefined {
  if (!menus || controls.length > 64) return
  // Count lookalikes as collisions without authorizing them in isolation.
  const matches = menus.filter((s) => roots.some((r) => canonical(r) === caption(canonical(s))))
  const root = matches[0]
  if (matches.length !== 1 || !root || !roots.includes(caption(root))) return
  const fields = controls.filter((c) => c.kind !== 'menu')
  const documents = fields.filter((c) => c.kind === 'multiline')
  const doc = documents[0]
  if (
    documents.length !== 1 ||
    !doc ||
    !isBlankEditor(doc) ||
    fields.some(
      (c) => c !== doc && (c.kind !== 'text' || c.value !== '' || c.selected !== undefined),
    )
  )
    return
  return root
}

export function suggestEditor(candidates: Candidate[], start: DesktopView): Choice[] | undefined {
  const root = editorMenu(start)
  const { controls } = start
  if (
    !root ||
    candidates.length > controls.length ||
    new Set(candidates.map((c) => c.name)).size !== candidates.length
  )
    return

  const choice = (c: Control, reason: string): Choice | undefined => {
    const { value, selected, disabled, ...spec } = c
    const label = title(c)
    if (controls.filter((other) => canonical(title(other)) === canonical(label)).length !== 1)
      return
    const matches = candidates.filter((item) => item.title === label && same(item.control, spec))
    if (matches.length === 1) return { name: matches[0]!.name, title: label, reason }
  }
  const field = choice(
    controls.find((c) => c.kind === 'multiline')!,
    '唯一可写的空白文档',
  )
  if (!field) return
  const found = new Map<Rule, Choice>()
  for (const c of controls) {
    const groups = c.groups
    if (
      c.kind !== 'menu' ||
      !['MENU_ITEM', 'AXMenuItem'].includes(c.role) ||
      groups?.[0] !== root ||
      groups.length > 2 ||
      (groups.length === 2 && !submenu.test(caption(groups[1]!)))
    )
      continue
    const text = caption(c.label)
    const rule = rules.find(([label]) => label.test(text))
    if (!rule) continue
    const match = choice(c, rule[1])
    if (!match || found.has(rule)) return
    found.set(rule, match)
  }

  // Reserve two slots for a selection and its dependent trial. Selection
  // alone is not a transformation. A disabled command may activate on input.
  const choices = [field]
  for (const rule of lines) if (found.has(rule)) choices.push(found.get(rule)!)
  const helper = found.get(select)
  if (helper && choices.length <= 5 && cases.some((rule) => found.has(rule))) {
    choices.push(helper)
    for (const rule of cases)
      if (choices.length < 7 && found.has(rule)) choices.push(found.get(rule)!)
  }
  return choices.length > 1 ? choices : undefined
}
