import { basename, resolve } from 'node:path'
import { parseHelp, type Option } from '../help/parse.js'
import { profile, type Profile } from './profile.js'
import { samples } from './index.js'

function isJson(value: string) {
  try {
    JSON.parse(value)
    return true
  } catch {
    return false
  }
}

// Propose finite dimensions, never executable instructions from help prose.
// Only training rows influence the draft. A human still selects the trusted executable.
export function draftFilter(executable: string, help: string, examples: unknown) {
  const program = basename(executable)
  const parsed = samples.safeParse(examples)
  if (!parsed.success) throw new Error('FILTER_EXAMPLES: expected 2-8 input and output pairs.')
  const training = parsed.data.slice(0, -1)
  const doc = parseHelp(program, help)
  if (
    !doc.command ||
    doc.usages.some((u) => u.name !== program) ||
    doc.unknowns.some((u) => u.reason === 'usage-program-mismatch')
  )
    throw new Error('FILTER_USAGE_MISMATCH')
  const json = training.every((s) => isJson(s.input) && isJson(s.output))
  const multiline = training.some((s) => s.output.trim().includes('\n'))
  const options: Profile['options'] = []
  const evidence: { flag: string; line: number; reason: string }[] = []
  const omitted: { flag: string; line: number }[] = []
  let count = 1
  function add(o: Option, values: (string | boolean)[], reason: string) {
    const candidate = { flag: o.name, values }
    if (
      !profile.safeParse({ version: 1, program, executable, options: [...options, candidate] })
        .success
    ) {
      omitted.push({ flag: o.name, line: o.line })
      return
    }
    count *= values.length
    options.push(candidate)
    evidence.push({ flag: o.name, line: o.line, reason })
  }
  for (const o of doc.options) {
    if (doc.options.filter((other) => other.name === o.name).length !== 1) continue
    const { name, parameters, choices } = o
    if (parameters.length === 0) {
      if (name === '--no-config' || name === '--no-editorconfig')
        add(o, [true], 'disable-local-configuration')
      else if (!multiline && /^--(?:compact(?:-output)?|single-line|minify)$/.test(name))
        add(o, [false, true], 'single-line')
      else if (json && name === '--sort-keys') add(o, [false, true], 'json-key-order')
      else if (/^--(?:upper|lower|uppercase|lowercase|trim|reverse|unique)$/.test(name))
        add(o, [false, true], 'text-transform')
    } else if (parameters.length === 1) {
      if (
        multiline &&
        /^--(?:indent|tab-width|indent-size)$/.test(name) &&
        /^(?:int|integer|width|count|number|size|n)$/i.test(parameters[0]!)
      ) {
        const values = ['2', '4'].filter((v) => !choices.length || choices.includes(v))
        if (values.length) add(o, values, 'multiline-indent')
      } else if (
        choices.length &&
        /^--(?:parser|format|case|style|order|mode|align|normalization)$/.test(name)
      ) {
        const formats =
          json && ['--parser', '--format'].includes(name)
            ? choices.filter((v) => v === 'json' || v === 'json-stringify')
            : []
        add(o, formats.length ? formats : choices, formats.length ? 'json-format' : 'declared-enum')
      }
    }
  }
  if (!options.length || !evidence.some((e) => e.reason !== 'disable-local-configuration'))
    throw new Error(
      'FILTER_NO_DRAFT: no supported formatting options. Review the saved help manually.',
    )
  const draft = profile.parse({ version: 1, program, executable: resolve(executable), options })
  return {
    draft,
    review: {
      program,
      candidates: count,
      sourceDigest: doc.sourceDigest,
      usageLine: doc.command.line,
      evidence,
      omitted,
      executed: false,
    },
  }
}
