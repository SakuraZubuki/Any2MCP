import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { z } from 'zod'
import { parseHelp } from '../help/parse.js'
import {
  identity,
  filterContract,
  loadProfile,
  type FilterContract,
  type Binding,
} from './profile.js'
import { identifier } from '../primitives.js'

type Selection = FilterContract['selected']
const text = z
  .string()
  .max(4096)
  .refine((t) => !t.includes('\0') && Buffer.from(t).toString() === t)
export const samples = z
  .array(z.strictObject({ input: text.refine((t) => t.length > 0), output: text }))
  .min(2)
  .max(8)
  .refine((items) => new Set(items.map((i) => i.input)).size === items.length)

async function invoke(binding: Binding, args: string[], input: string) {
  if ((await identity(binding.executable)) !== binding.programDigest)
    throw new Error('FILTER_CHANGED')
  const cwd = await mkdtemp(join(tmpdir(), 'any2mcp-filter-'))
  try {
    return await new Promise<string>((resolve, reject) => {
      const child = execFile(
        binding.executable,
        args,
        {
          shell: false,
          cwd,
          timeout: 4500,
          killSignal: 'SIGKILL',
          maxBuffer: 256 * 1024,
          encoding: 'buffer',
          env: {
            PATH: dirname(process.execPath) + ':/usr/bin:/bin',
            LANG: 'C',
            LC_ALL: 'C',
            HOME: cwd,
            TMPDIR: cwd,
            NO_COLOR: '1',
          },
        },
        (error, stdout, stderr) => {
          if (error || stderr.length || stdout.includes(0))
            return reject(new Error('FILTER_INVOCATION'))
          const data = stdout.toString('utf8')
          if (!Buffer.from(data).equals(stdout)) return reject(new Error('FILTER_ENCODING'))
          resolve(data)
        },
      )
      child.stdin?.on('error', () => reject(new Error('FILTER_STDIN')))
      child.stdin?.end(input)
    })
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}
async function candidates(binding: Binding) {
  const p = binding.profile
  const help = parseHelp(p.program, await invoke(binding, ['--help'], ''))
  if (
    !help.command ||
    help.usages.some((u) => u.name !== p.program) ||
    help.unknowns.some((u) => u.reason === 'usage-program-mismatch')
  )
    throw new Error('FILTER_USAGE_MISMATCH')
  let all: Selection[] = [[]]
  for (const dim of p.options) {
    const entries = help.options.filter((o) => o.name === dim.flag)
    const row = entries[0]
    if (!row || entries.length !== 1 || row.parameters.length > 1)
      throw new Error('FILTER_FLAG_UNSUPPORTED')
    for (const value of dim.values) {
      if (value === false) continue
      const valid =
        row.parameters.length === 0
          ? value === true
          : typeof value === 'string' &&
            (row.choices.length
              ? row.choices.includes(value)
              : /^(?:int|integer|width|count|number|size|n)$/i.test(row.parameters[0]!) &&
                /^[1-9][0-9]{0,2}$/.test(value) &&
                Number(value) <= 256)
      if (!valid) throw new Error('FILTER_VALUE_UNSUPPORTED')
    }
    all = all.flatMap((prefix) =>
      dim.values.map((value) => [...prefix, { flag: dim.flag, value, line: row.line }]),
    )
  }
  return { usageLine: help.command.line, helpDigest: help.sourceDigest, all }
}
function argv(row: Selection) {
  return row.flatMap((item) =>
    item.value === false ? [] : item.value === true ? [item.flag] : [item.flag, item.value],
  )
}

export async function learnFilter(file: string, name: string, examples: unknown) {
  return learnBoundFilter(await loadProfile(file), name, examples)
}

// Reuse the exact binding approved during project preflight, including the
// resolved executable and the permitted option combinations.
export async function learnBoundFilter(binding: Binding, name: string, examples: unknown) {
  identifier.parse(name)
  const parsed = samples.safeParse(examples)
  if (!parsed.success)
    throw new Error('FILTER_EXAMPLES: supply 2-8 distinct text inputs with exact outputs.')
  const training = parsed.data.slice(0, -1)
  const validation = parsed.data.at(-1)!
  const { all, usageLine, helpDigest } = await candidates(binding)
  const matches: Selection[] = []
  const start = Date.now()
  for (const row of all) {
    let ok = true
    for (const item of training) {
      if (Date.now() - start > 60000) throw new Error('FILTER_BUDGET')
      // Execution errors are inconclusive, not proof that a competing candidate is wrong.
      if ((await invoke(binding, argv(row), item.input)) !== item.output) {
        ok = false
        break
      }
    }
    if (ok) matches.push(row)
  }
  if (matches.length !== 1)
    throw new Error(
      matches.length
        ? 'FILTER_AMBIGUOUS: add a distinguishing training example.'
        : 'FILTER_NO_MATCH',
    )
  const selected = matches[0]!
  if ((await invoke(binding, argv(selected), validation.input)) !== validation.output)
    throw new Error('FILTER_HOLDOUT_FAILED')
  const contract = filterContract.parse({
    provider: 'filter',
    program: binding.profile.program,
    operation: name,
    profileDigest: binding.profileDigest,
    programDigest: binding.programDigest,
    usageLine,
    helpDigest,
    selected,
    candidates: all.length,
    training: training.length,
    heldOut: 1,
    inputs: [{ name: 'text', min: 1, max: 4096 }],
    outputs: [{ name: 'text', min: 0, max: 4096 }],
  })
  return { name, origin: 'filter:' + binding.profile.program, path: '/' + name, contract }
}
export async function runFilter(
  binding: Binding | undefined,
  contract: FilterContract,
  input: Record<string, string>,
) {
  const c = filterContract.parse(contract)
  if (
    !binding ||
    binding.profileDigest !== c.profileDigest ||
    binding.programDigest !== c.programDigest ||
    binding.profile.program !== c.program
  )
    throw new Error('FILTER_UNAUTHORIZED')
  const data = z.strictObject({ text: text.refine((t) => t.length > 0) }).parse(input)
  const { all, usageLine, helpDigest } = await candidates(binding)
  const row = all.find((v) => JSON.stringify(v) === JSON.stringify(c.selected))
  if (
    !row ||
    c.candidates !== all.length ||
    c.usageLine !== usageLine ||
    c.helpDigest !== helpDigest
  )
    throw new Error('FILTER_CHANGED')
  return { text: text.parse(await invoke(binding, argv(row), data.text)) }
}
