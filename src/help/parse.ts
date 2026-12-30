import { digest } from '../toolpacks/engine.js'

// Reports hold syntax and source locations only. Never persist help prose, examples or defaults.
export type Ref = { name: string; line: number }
export type Option = Ref & {
  aliases: string[]
  parameters: string[]
  choices: string[]
  choicesLine?: number
}
export type HelpReport = {
  program: string
  sourceDigest: string
  command: Ref | null
  usages: Ref[]
  subcommands: Ref[]
  options: Option[]
  positionals: Ref[]
  unknowns: { reason: string; line?: number }[]
}
const word = /^[a-z0-9][a-z0-9_.-]{0,62}$/i
const privateOrRemote =
  /(?:^|[-_.])(?:auth|pass(?:word|wd)?|credentials?|cookie|token|secrets?|private[-_]?key|api[-_]?key|headers?|upload|download|server|host|port|proxy|connect|endpoint|url|http|tls|ssh|login|logout)(?:$|[-_.])/i

function choicesOf(text: string): string[] {
  const list = text.split(/\s*[,|]\s*/)
  return list.length >= 2 && list.length <= 32 && list.every((s) => word.test(s))
    ? [...new Set(list)]
    : []
}
const declaredChoices = /\[(?:possible values|choices):\s*([^\]]+)\]/i
function parseOption(text: string, line: number): Option | undefined {
  const [head = '', ...tail] = text.split(/(?:\t+| {2,})/)
  let rest = head
  const flags: string[] = []
  while (rest.startsWith('-')) {
    const m = /^(--[a-zA-Z0-9][\w-]{0,62}|-[a-zA-Z0-9])(?=[,=\s\[]|$)/.exec(rest)
    if (!m?.[1]) return
    flags.push(m[1])
    rest = rest.slice(m[0].length).replace(/^,?\s*/, '')
  }
  const name = flags.find((f) => f.startsWith('--')) ?? flags[0]
  if (!name || flags.some((f) => privateOrRemote.test(f))) return
  const args = rest
    .replace(/^\[=?|^=/, '')
    .replace(/\]$/, '')
    .trim()
  const namedChoices = declaredChoices.exec(tail.join(' '))?.[1]
  const literal = /^[<{]?([\w.,| -]+)[>}]?$/.exec(args)?.[1] ?? ''
  const choices = choicesOf(namedChoices ?? literal)
  const parameters =
    choices.length && !namedChoices
      ? ['VALUE']
      : args
          .split(/\s+/)
          .map((s) => s.replace(/^<|>$/g, '').replace(/\.\.\.$/, ''))
          .filter((s) => word.test(s))
  if (args && (!parameters.length || parameters.length > 3)) return
  return { name, line, aliases: flags.filter((f) => f !== name), parameters, choices }
}

// Some native tools print argv[0] as an absolute path. Keep only a plain name
// in the report. Never take an executable location from the supplied help.
function synopsisName(value: string) {
  if (value.startsWith('/') && !value.split('/').includes('..'))
    return value.split('/').at(-1) ?? ''
  return value
}
function inferUsage(source: string, line: number, report: HelpReport) {
  // Only the explicitly supported standard-library module gets a module identity.
  const python = /^python(?:3(?:\.\d+)?)?\s+-m\s+json\.tool(?:\s|$)/i.test(source)
  const [raw = '', ...args] = source
    .trim()
    .replace(/\[--?[A-Za-z][^\[\]]*\]/g, '')
    .replace(
      /<([a-zA-Z_][a-zA-Z_ -]{0,62})>/g,
      (_all, token: string) => '<' + token.trim().replace(/ +/g, '_') + '>',
    )
    .split(/\s+/)
  const exe = synopsisName(raw)
  if (!python && (!word.test(exe) || privateOrRemote.test(exe))) return
  if (!python && exe === 'python_json')
    report.unknowns.push({ reason: 'usage-program-mismatch', line })
  const ref = { name: python ? 'python_json' : exe, line }
  report.usages.push(ref)
  report.command ??= ref
  if (python) return
  for (const s of args) {
    if (/^\[(?:OPTIONS?|FLAGS?)\]$/i.test(s)) continue
    if (/^\{.+\}$/.test(s)) {
      for (const name of choicesOf(s.slice(1, -1))) {
        if (!privateOrRemote.test(name)) report.subcommands.push({ name, line })
      }
      continue
    }
    const label = s
      .replace(/^\[/, '')
      .replace(/(?:\]|\.)+$/, '')
      .replace(/^<|>$/g, '')
    if (
      !word.test(label) ||
      privateOrRemote.test(label) ||
      /^(?:COMMANDS?|SUBCOMMANDS?)$/i.test(label)
    )
      continue
    if (/^[a-z][a-z0-9-]*$/.test(s)) report.subcommands.push({ name: label, line })
    else report.positionals.push({ name: label, line })
  }
}

export function parseHelp(program: string, help: string): HelpReport {
  if (!word.test(program) || privateOrRemote.test(program))
    throw new Error('Expected a plain local program identifier')
  if (Buffer.byteLength(help) > 256 * 1024 || help.includes('\0'))
    throw new Error('Expected a small text help document')
  const lines = help
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
  if (lines.length > 4096 || lines.some((s) => s.length > 4096))
    throw new Error('Help document exceeds line limits')
  const report: HelpReport = {
    program,
    sourceDigest: digest(help),
    command: null,
    usages: [],
    subcommands: [],
    options: [],
    positionals: [],
    unknowns: [],
  }
  let section: 'usage' | 'options' | 'subcommands' | 'positionals' | 'other' = 'other'
  let current: Option | undefined
  for (const [index, raw] of lines.entries()) {
    const line = index + 1
    const text = raw.replace(/\x1b\[[0-9;]*m/g, '').trim()
    if (section === 'options' && current && /^\s/.test(raw) && text.startsWith('[')) {
      const list = declaredChoices.exec(text)?.[1]
      if (list) {
        current.choices = choicesOf(list)
        current.choicesLine = line
        if (!current.choices.length) report.unknowns.push({ reason: 'unrecognized-choices', line })
        continue
      }
    }
    if (!text || text.endsWith(':') || text.endsWith('：')) current = undefined
    const usage = /^(?:usage|用法)\s*[:：]\s*(.*)$/i.exec(text)
    if (usage) {
      section = 'usage'
      if (usage[1]) {
        const count = report.usages.length
        inferUsage(usage[1], line, report)
        if (count === report.usages.length) {
          section = 'other'
          report.unknowns.push({ reason: 'usage-program-mismatch', line })
        }
      }
      continue
    }
    if (!text) {
      if (section === 'usage') section = 'other'
      continue
    }
    if (
      /^(?:(?:command|optional|required|global|available|additional|other|output|input|format|config) )?(?:options?|flags?|optional arguments|选项|参数)[:：]$/i.test(
        text,
      )
    ) {
      section = 'options'
      continue
    }
    if (/^(?:(?:available|supported) )?(?:sub)?(?:commands?|命令|子命令)[:：]$/i.test(text)) {
      section = 'subcommands'
      continue
    }
    if (/^(?:positional )?(?:arguments|positionals|位置参数)[:：]$/i.test(text)) {
      section = 'positionals'
      continue
    }
    if (/^(?:[a-z][a-z /_-]*:|示例[:：]|例子[:：])$/i.test(text)) {
      section = 'other'
      continue
    }
    if (section === 'usage') {
      if (
        (!report.command && /^\s/.test(raw)) ||
        (report.command &&
          /^\s/.test(raw) &&
          synopsisName(text.split(/\s/)[0]!) === report.command.name)
      )
        inferUsage(text, line, report)
      continue
    }
    if (section === 'options' && text.startsWith('-') && !/^--(?:\s|$)/.test(text)) {
      const option = parseOption(text, line)
      current = option
      if (option) report.options.push(option)
      else report.unknowns.push({ reason: 'unsupported-option-syntax-or-scope', line })
    }
    if (section === 'subcommands' || section === 'positionals') {
      const name = text
        .split(/\s+/)[0]
        ?.replace(/^[[<]/, '')
        .replace(/[\]>]$/, '')
      if (!name || !word.test(name) || privateOrRemote.test(name) || /^\s{8,}/.test(raw)) continue
      // Prefer the dedicated section to the less precise synopsis.
      const inferred = report[section].find((item) => item.name === name)
      if (inferred) inferred.line = line
      else report[section].push({ name, line })
    }
  }
  for (const section of ['positionals', 'subcommands'] as const) {
    const seen = new Set<string>()
    report[section] = report[section].filter((ref) => {
      if (seen.has(ref.name)) return false
      seen.add(ref.name)
      return true
    })
  }
  if (!report.command) report.unknowns.push({ reason: 'provide-usage-heading' })
  else if (report.usages.some((u) => u.name !== program))
    report.unknowns.push({ reason: 'usage-program-mismatch' })
  if (!report.options.length) report.unknowns.push({ reason: 'provide-options-section' })
  return report
}
