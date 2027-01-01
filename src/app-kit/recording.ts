import { isDeepStrictEqual as same } from 'node:util'
import { isAbsolute, resolve } from 'node:path'
import { z } from 'zod'
import { hash } from '../live/local.js'
import { identifier } from '../primitives.js'
import {
  actionSchema,
  catalogSchema,
  check,
  digest,
  pinSchema,
  row,
  shape,
  toolName,
  type Catalog,
} from './contract.js'
import { partitions, readScope, selector, verifyPartitions } from './scope.js'
import {
  encode,
  normalized,
  timeWindow,
  timeOf,
  overlaps,
  witnesses,
  type Rule,
  type Projection,
  type Interval,
} from './time.js'
import { infer, inferArguments, render } from './infer.js'

export type Fields = Catalog['actions'][number]['fields']
export type Sample = {
  args: Record<string, string>
  argv: string[]
  added: Record<string, unknown>
}
export type FileInputs = { directory: string; names: string[] }
export type Mapping = {
  argv: (string | (Projection & { prefix: string; files?: FileInputs }))[]
  readAs?: Record<string, Rule>
  columns: Record<string, string>
}

const word = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\p{Cc}\p{Cf}\p{Cs}]+$/u)
const file = word.refine((s) => isAbsolute(s) && resolve(s) === s)
const argv = z.array(word).min(1).max(32)
const example = z.strictObject({
  args: row,
  argv: argv.describe(
    'Arguments only. Each variable occupies one token, optionally after a fixed prefix such as --title= or project:. Vary every field in the first two examples.',
  ),
})
const named = { name: toolName, description: actionSchema.shape.description }
const editExample = z.strictObject({
  value: word,
  argv: z
    .array(z.union([word, z.strictObject({ recordId: z.literal(true) })]))
    .min(3)
    .max(32),
})
// Only explicitly reviewed evidence may change how we compare native JSON.
const readback = z
  .strictObject({
    keyInput: identifier
      .optional()
      .describe(
        'The id or utc input used as the stable string idField. UTC keys require compact YYYYMMDDTHHmmssZ. Include this input in lookup.fields if publishing search. Omit for generated IDs.',
      ),
    single: z
      .array(identifier)
      .min(1)
      .max(12)
      .optional()
      .describe(
        'Native JSON columns that always contain exactly one non-empty string in an array.',
      ),
    ordinal: z
      .strictObject({
        column: identifier,
        order: z.enum(['ascending', 'descending']),
      })
      .optional()
      .describe(
        'For rows strictly sorted by string idField, require the named integer position column to be exactly 1..N or N..1.',
      ),
    count: argv
      .optional()
      .describe(
        'Separate fixed read-only arguments, without executable, returning just the total number of rows.',
      ),
  })
  .describe(
    'For one JSON list without partitions or edits. Every check applies to every read, including existing records.',
  )
export const recipeSchema = z.strictObject({
  app: catalogSchema.shape.app,
  revision: catalogSchema.shape.revision,
  executable: file,
  read: z
    .array(z.union([word, selector]))
    .min(1)
    .max(32)
    .describe(
      'Internal verification only. Give the fixed list arguments without executable or output, optionally with one approved scope after the first token. For a user-callable list or search tool, also set lookup.',
    ),
  format: z.enum(['lines', 'json', 'json-pages']),
  fileDirectory: file
    .refine((s) => s.startsWith('/') && s !== '/' && !s.includes(','))
    .optional()
    .describe(
      'Only for a list of exact absolute paths, one per line in append order. Supply the fixed directory without trailing slash. Use one id or text field with action.allowed listing every approved basename. Write one full path as a token or --option=/directory/name. The owner must pin the inputs separately.',
    ),
  pages: z
    .int()
    .min(1)
    .max(366)
    .optional()
    .describe(
      'Required only with json-pages. Exact number of newline-delimited JSON arrays including empty arrays.',
    ),
  timeWindow: timeWindow.optional(),
  idField: identifier.optional(),
  readback: readback.optional(),
  action: actionSchema.omit({ demos: true }).extend({
    id: toolName,
    allowed: z.record(identifier, z.array(word).min(1).max(64)).optional(),
  }),
  examples: z.array(example).min(3).max(12),
  lookup: z
    .strictObject({ ...named, fields: z.array(identifier).min(1).max(12) })
    .describe(
      'Required for user-facing listing or search. Choose a tool name and the logical fields the owner consents to disclose. Omit to keep reads internal.',
    )
    .optional(),
  edit: z
    .strictObject({ ...named, field: identifier, examples: z.array(editExample).min(3).max(12) })
    .describe(
      'Optional single-field update on a JSON collection. Provide one change per added example in order, with one {recordId:true} token for the actual new ID. Requires lookup of that field.',
    )
    .optional(),
})
export const draftSchema = recipeSchema.omit({ executable: true })
export type Recipe = z.infer<typeof recipeSchema>
const reference = z.strictObject({ path: file, sha256: pinSchema })
export const binarySchema = reference.extend({
  config: reference.optional(),
  inputs: z.array(reference).min(1).max(64).optional(),
  home: z
    .strictObject({
      path: file,
      device: z.string().regex(/^\d+$/),
      inode: z.string().regex(/^\d+$/),
    })
    .optional(),
})
export type Binary = z.infer<typeof binarySchema>
export const idColumn = (r: Recipe) => r.idField ?? 'recordId'
export const maxRows = 2048

// Unlike a generated ID, a natural key is known before the first trial.
// IDs are ASCII tokens, so only compact UTC fits the record ID contract.
export function naturalKey(r: Recipe, args: Record<string, string>) {
  const field = r.readback?.keyInput
  if (!field) return
  const value =
    r.action.fields[field] === 'utc'
      ? encode({ field, transform: { format: 'compact' } }, args)
      : args[field]
  check(typeof value === 'string', 'IDENTITY')
  return value
}

// A file argument can only select among exact, separately pinned inputs.
export function fileInputs(r: Recipe): FileInputs | undefined {
  if (!r.fileDirectory) return
  const fields = Object.keys(r.action.fields)
  const field = fields[0]!
  const names = r.action.allowed?.[field]
  check(
    r.format === 'lines' &&
      fields.length === 1 &&
      names &&
      ['id', 'text'].includes(r.action.fields[field]!) &&
      names.every((n) => !/[\\/,]/.test(n) && n !== '.' && n !== '..') &&
      new Set(names.map((n) => n.normalize('NFC').toLowerCase())).size === names.length,
    'FILES',
  )
  return { directory: r.fileDirectory, names }
}

export function recipeArguments(r: Recipe) {
  return inferArguments(r.action.fields, r.examples, r.timeWindow, fileInputs(r))
}

// No runtime parameter selects a command, an option, a URL or an arbitrary path.
// Even an explicitly enumerated value must obey its original field type.
export function argumentSchema(r: Recipe, mapping?: Mapping) {
  const wholeMinutes =
    mapping &&
    (mapping.argv.some((t) => typeof t !== 'string' && t.transform?.format === 'utc-minute') ||
      Object.values(mapping.readAs ?? {}).some((t) => t.format === 'utc-minute'))
  const types = shape(r.action.fields)
  return z.strictObject(
    Object.fromEntries(
      Object.entries(types).map(([key, type]) => {
        const choices = r.action.allowed?.[key]
        const field =
          r.action.fields[key] === 'text'
            ? type.regex(/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._()-]*$/u)
            : type
        const typed = wholeMinutes && r.action.fields[key] === 'utc' ? field.regex(/:00Z$/) : field
        const value = choices ? typed.and(z.enum(choices)) : typed
        if (r.timeWindow && r.action.fields[key] === 'utc')
          return [
            key,
            value.describe(
              (wholeMinutes
                ? 'UTC timestamp ending in :00Z, whole minutes only. '
                : 'UTC timestamp with seconds and Z. ') +
                'Start in [' +
                r.timeWindow.from +
                ', ' +
                r.timeWindow.until +
                '). Any duration must finish within this interval.' +
                (r.timeWindow.rejectOverlap ? ' Overlaps with existing records are rejected.' : ''),
            ),
          ]
        return [key, value]
      }),
    ),
  )
}
// The unrepresentable marker lets us fit the command before running any trials.
// At execution it is replaced only by the independently observed record ID.
export function editArguments(r: Recipe) {
  const { edit } = r
  check(
    edit &&
      r.format !== 'lines' &&
      (!r.timeWindow || !['utc', 'minutes'].includes(r.action.fields[edit.field]!)) &&
      r.lookup?.fields.includes(edit.field) &&
      edit.examples.length === r.examples.length,
    'EDIT',
  )
  const field = argumentSchema(r).shape[edit.field]
  const samples = edit.examples.map(({ value, argv }, i) => {
    check(
      field?.safeParse(value).success &&
        value !== r.examples[i]!.args[edit.field] &&
        argv.filter((t) => typeof t !== 'string').length === 1,
      'EDIT',
    )
    const recordId = '\u0000' + i
    return {
      args: { recordId, value },
      argv: argv.map((t) => (typeof t === 'string' ? t : recordId)),
    }
  })
  const tokens = inferArguments({ recordId: 'id', value: 'text' }, samples)
  check(typeof tokens[0] === 'string', 'COMMAND')
  return tokens
}
export function validateRecipe(raw: unknown) {
  const r = recipeSchema.parse(raw)
  check(
    (r.format !== 'lines') === (r.idField !== undefined) &&
      (r.format === 'json-pages') === (r.pages !== undefined),
    'FORMAT',
  )
  check(!r.timeWindow || r.format !== 'lines', 'TIME_WINDOW')
  if (r.readback) {
    const { keyInput, single = [], ordinal, count } = r.readback
    const columns = [r.idField, ...single, ...(ordinal ? [ordinal.column] : [])]
    check(
      r.format === 'json' &&
        !r.edit &&
        r.read.every((t) => typeof t === 'string') &&
        (keyInput || single.length || ordinal || count) &&
        new Set(columns).size === columns.length &&
        (!count || !same(count, r.read)),
      'READBACK_RULE',
    )
    if (keyInput) {
      const kind = r.action.fields[keyInput]
      check(
        (kind === 'id' || (kind === 'utc' && r.timeWindow)) &&
          new Set(r.examples.map((e) => e.args[keyInput])).size === r.examples.length,
        'IDENTITY',
      )
    }
  }
  const allowed = r.action.allowed ?? {}
  const schema = argumentSchema(r)
  for (const [name, values] of Object.entries(allowed)) {
    const field = schema.shape[name]
    check(
      Object.hasOwn(r.action.fields, name) &&
        field &&
        new Set(values).size === values.length &&
        values.every((v) => field.safeParse(v).success),
      'CHOICES',
    )
  }
  const intervals: Interval[] = []
  for (const e of r.examples) {
    check(schema.safeParse(e.args).success && !same(e.argv, r.read), 'INPUT')
    const range = timeOf(r, e.args)
    if (range && r.timeWindow?.rejectOverlap) {
      check(!intervals.some((prev) => overlaps(prev, range)), 'TIME_CONFLICT')
      intervals.push(range)
    }
  }
  readScope(r)
  if (r.lookup) {
    const keys = r.lookup.fields
    check(
      (!r.readback?.keyInput || keys.includes(r.readback.keyInput)) &&
        new Set(keys).size === keys.length &&
        keys.every((k) => Object.hasOwn(r.action.fields, k)),
      'PROJECTION',
    )
    const names = [r.action.id, r.lookup.name, ...(r.edit ? [r.edit.name] : [])].map((n) =>
      n.toLowerCase(),
    )
    check(new Set(names).size === names.length, 'TOOL')
  }
  if (r.edit) editArguments(r)
  // Detect a common draft error before trial runs: a sample column copied as the query.
  for (const key of Object.keys(r.action.fields))
    check(
      !same(
        r.read,
        r.examples.map((e) => e.args[key]),
      ),
      'QUERY',
    )
  const tokens = recipeArguments(r)
  const first = tokens[0]!
  // A sole --option=PATH keeps its option name fixed. A positional file
  // must follow a fixed command, never occupy the command slot.
  check(
    typeof first === 'string' ||
      (tokens.length === 1 && first.files && first.prefix.startsWith('--')),
    'COMMAND',
  )
  for (const token of tokens) {
    if (typeof token === 'string' || !token.files) continue
    const mapping = { argv: tokens, columns: { [token.field]: 'value' } }
    for (const name of token.files.names) {
      const write = render(mapping, { [token.field]: name })
      check(argv.safeParse(write).success && !same(r.read, write), 'COMMAND')
    }
  }
  const count = r.readback?.count
  if (count)
    check(
      count.length !== tokens.length ||
        tokens.some((token, i) =>
          typeof token === 'string' ? count[i] !== token : !count[i]!.startsWith(token.prefix),
        ),
      'COMMAND',
    )
  return r
}

// Persist only values that matched a supplied sample. Fingerprints cover
// every row of the independently read collections, including other records.
export const witnessSchema = z.strictObject({
  before: pinSchema,
  after: pinSchema,
  count: z.int().nonnegative().lt(maxRows),
  id: pinSchema,
  added: z.record(word, z.union([word, z.int()])),
  partitions: partitions.optional(),
})
export type Witness = z.infer<typeof witnessSchema>
const changeSchema = z.strictObject({
  before: pinSchema,
  after: pinSchema,
  id: pinSchema,
  column: identifier,
  from: word,
  to: word,
  partitions: partitions.optional(),
})
export type Change = z.infer<typeof changeSchema>
export const recordingSchema = z.strictObject({
  version: z.literal(1),
  recipe: recipeSchema,
  binary: binarySchema,
  trials: z.array(witnessSchema).min(3).max(12),
  changes: z.array(changeSchema).min(3).max(12).optional(),
})
export type Recording = z.infer<typeof recordingSchema>

export function additions(r: Recipe, trials: Witness[]) {
  check(
    trials.length === r.examples.length && new Set(trials.map((w) => w.id)).size === trials.length,
    'EVIDENCE',
  )
  const scope = readScope(r)
  const samples = r.examples.map((e, i) => {
    const expected = witnesses(r.action.fields, r.timeWindow, e.args)
    const t = trials[i]!,
      prior = trials[i - 1]
    check(
      t.before !== t.after &&
        (!prior || (prior.after === t.before && prior.count + 1 === t.count)) &&
        Object.values(t.added).every((value) => expected.has(value)),
      'EVIDENCE',
    )
    if (r.readback?.keyInput) {
      const key = t.added[idColumn(r)]
      check(key === naturalKey(r, e.args) && digest(key) === t.id, 'IDENTITY')
    }
    if (r.fileDirectory) {
      const name = Object.values(e.args)[0]!
      check(
        t.id === digest(hash(r.fileDirectory + '/' + name)) && same(t.added, { value: name }),
        'EVIDENCE',
      )
    }
    verifyPartitions(scope, t, scope && e.args[scope.field])
    return { ...e, added: t.added }
  })
  const { id, description, fields } = r.action
  if (r.timeWindow?.rejectOverlap) check(trials[0]!.count === 0, 'TIME_BASELINE')
  const mapping = infer(
    fields,
    samples,
    idColumn(r),
    r.timeWindow,
    r.readback?.keyInput,
    fileInputs(r),
  )
  if (r.readback?.single)
    check(
      r.readback.single.every((c) => Object.values(mapping.columns).includes(c)),
      'COLUMN',
    )
  if (scope) check(mapping.columns[scope.field] === scope.column, 'SCOPE_COLUMN')
  const demos = samples.map(({ args, added }) => {
    const row = normalized(mapping, added)
    return {
      args,
      observed: Object.fromEntries(
        Object.entries(mapping.columns).map(([name, key]) => [name, row[key]]),
      ),
    }
  })
  const catalog = catalogSchema.parse({
    app: r.app,
    revision: r.revision,
    actions: [{ id, description, fields, demos }],
  })
  const lesson = {
    tools: [{ name: id, action: id, inputs: demos.map((d) => d.args) }],
    ...(r.lookup && { include: r.edit ? 'lookup_and_edit' : 'lookup' }),
  }
  return { mapping, catalog, lesson }
}
export function derive(raw: unknown) {
  const record = recordingSchema.parse(raw)
  const r = validateRecipe(record.recipe)
  const files = fileInputs(r)
  check(
    same(
      record.binary.inputs?.map((f) => f.path),
      files?.names.map((n) => files.directory + '/' + n),
    ),
    'EVIDENCE',
  )
  const { trials, changes } = record
  const scope = readScope(r)
  const { mapping, catalog, lesson } = additions(r, trials)
  let edit: Mapping | undefined
  if (r.edit) {
    const column = mapping.columns[r.edit.field]!
    check(changes?.length === trials.length, 'EVIDENCE')
    for (const [i, change] of changes.entries()) {
      verifyPartitions(scope, change, scope && r.examples[i]!.args[scope.field])
      check(
        change.before === (i ? changes[i - 1] : trials.at(-1))!.after &&
          change.before !== change.after &&
          change.id === trials[i]!.id &&
          change.column === column &&
          change.from === trials[i]!.added[column] &&
          change.to === r.edit.examples[i]!.value,
        'EVIDENCE',
      )
    }
    edit = { argv: editArguments(r), columns: { recordId: idColumn(r), value: column } }
  } else check(!changes, 'EVIDENCE')
  const evidence = {
    type: 'collection' as const,
    format: r.format,
    executable: r.executable,
    binary: record.binary,
    read: r.read,
    ...(r.timeWindow && { timeWindow: r.timeWindow }),
    ...(r.pages && { pages: r.pages }),
    ...(scope && { scope }),
    idField: idColumn(r),
    ...(r.readback && { readback: r.readback }),
    mapping,
    ...(r.action.allowed && { allowed: r.action.allowed }),
    training: trials.length - 1,
    holdout: 1,
    ...(r.lookup && { lookup: r.lookup }),
    ...(r.edit && { edit: { name: r.edit.name, field: r.edit.field, mapping: edit } }),
    trace: digest(changes ? [trials, changes] : trials),
  }
  return { record, mapping, catalog, lesson, evidence, edit }
}
export type Learned = ReturnType<typeof derive>
