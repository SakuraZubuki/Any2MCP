import { execFile } from 'node:child_process'
import { realpath, lstat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual as same, promisify } from 'node:util'
import { z } from 'zod'
import { hash, regular } from '../live/local.js'
import { parseJson } from '../strict-json.js'
import { check, digest, observation } from './contract.js'
import { readScope, verifyPartitions, type Scope } from './scope.js'
import { normalized, timeOf, observedTime, overlaps, witnesses } from './time.js'
import { render } from './infer.js'
import { canonical, lookup, projectRecord, lookupInput } from './lookup.js'
import {
  additions,
  fileInputs,
  editArguments,
  type Change,
  argumentSchema,
  derive,
  idColumn,
  maxRows,
  naturalKey,
  type Binary,
  type Mapping,
  type Learned,
  type Recipe,
  type Witness,
} from './recording.js'

const run = promisify(execFile)
type Item = Record<string, unknown>
type Snapshot = Map<string, Item>
type Args = Record<string, string>

export async function executable(
  r: Recipe | Pick<Recipe, 'executable'>,
  configFile?: string,
  pinInputs?: string,
): Promise<Binary> {
  const path = await realpath(r.executable)
  const info = await lstat(path)
  check(info.isFile() && !!(info.mode & 0o111) && !(info.mode & 0o022), 'PROGRAM')
  const binary: Binary = { path, sha256: hash(await regular(path, 64 * 1024 * 1024)) }
  if (configFile !== undefined) {
    // Only the owner can opt in. A draft cannot choose an additional file to read.
    const config = resolve(configFile)
    check(
      'read' in r &&
        r.read.includes(config) &&
        r.examples.every(({ argv }) => argv.includes(config)) &&
        (!r.readback?.count || r.readback.count.includes(config)) &&
        (!r.edit || r.edit.examples.every(({ argv }) => argv.includes(config))) &&
        (await realpath(config)) === config &&
        !((await lstat(config)).mode & 0o022),
      'CONFIG_FILE',
    )
    binary.config = { path: config, sha256: hash(await regular(config, 256 * 1024)) }
  }
  const files = 'action' in r && fileInputs(r)
  if (files) {
    // The draft alone cannot cause even a preview to read input files.
    check(pinInputs !== undefined && resolve(pinInputs) === files.directory, 'PIN_INPUTS')
    let remaining = 32 * 1024 * 1024
    const seen = new Set<string>()
    binary.inputs = []
    for (const name of files.names) {
      const input = join(files.directory, name)
      const info = await lstat(input)
      check(
        info.isFile() &&
          info.nlink === 1 &&
          !(info.mode & 0o022) &&
          (await realpath(input)) === input,
        'INPUT_FILE',
      )
      const data = await regular(input, remaining, seen)
      remaining -= data.length
      binary.inputs.push({ path: input, sha256: hash(data) })
    }
  } else check(pinInputs === undefined, 'PIN_INPUTS')
  return binary
}

// A running companion uses the very same private HOME created for this recording.
export async function sessionHome(root: string) {
  const path = join(root, 'state')
  const info = await lstat(path, { bigint: true })
  check(
    info.isDirectory() &&
      !(info.mode & 0o077n) &&
      process.getuid?.() === Number(info.uid) &&
      (await realpath(path)) === path,
    'HOME',
  )
  return { path, device: String(info.dev), inode: String(info.ino) }
}

export async function checkProgram(root: string, r: Recipe, binary: Binary) {
  const current = await executable(r, binary.config?.path, binary.inputs && r.fileDirectory)
  if (binary.home) current.home = await sessionHome(root)
  check(same(current, binary), 'CHANGED')
}

function parseRows(r: Recipe, bytes: Buffer) {
  if (r.format !== 'lines') {
    const rows = z.array(z.record(z.string(), z.unknown())).max(maxRows)
    if (r.format === 'json') return rows.parse(parseJson(bytes))
    const pages = new TextDecoder('utf8', { fatal: true })
      .decode(bytes)
      .replace(/\r?\n$/, '')
      .split(/\r?\n/)
    check(pages.length === r.pages, 'PAGES')
    const items: Item[] = []
    for (const page of pages) {
      items.push(...rows.parse(parseJson(Buffer.from(page))))
      check(items.length <= maxRows, 'LIMIT')
    }
    return items
  }
  if (!bytes.length) return []
  const files = fileInputs(r)
  if (files && bytes.length === 1 && bytes[0] === 10) return []
  const paths = files && new Map(files.names.map((name) => [files.directory + '/' + name, name]))
  const raw = new TextDecoder('utf8', { fatal: true, ignoreBOM: !!files }).decode(bytes)
  const lines = raw.replace(/\r?\n$/, '').split(/\r?\n/)
  check(lines.length <= maxRows, 'LIMIT')
  return lines.map((value) => {
    check(
      value.length > 0 &&
        value.length <= 1024 &&
        value.trim() === value &&
        !/[\p{Cc}\p{Cf}]/u.test(value),
      'LINE',
    )
    if (paths) check(paths.has(value), 'FILE_READBACK')
    return { recordId: hash(value), value: paths ? paths.get(value)! : value }
  })
}
export function collection(r: Recipe, bytes: Buffer): Snapshot {
  const rows: Item[] = parseRows(r, bytes)
  const snapshot: Snapshot = new Map()
  const { single, ordinal, keyInput } = r.readback ?? {}
  let previous = ''
  for (const row of rows) {
    const raw = row[idColumn(r)]
    if (keyInput || ordinal) check(typeof raw === 'string', 'IDENTITY')
    const id = typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 ? String(raw) : raw
    check(
      typeof id === 'string' && observation.shape.id.safeParse(id).success && !snapshot.has(id),
      'IDENTITY',
    )
    // These transformations are invertible. A scalar is never accepted in
    // place of a singleton. An ordinal is reconstructed from every sorted key.
    for (const column of single ?? []) {
      const value = row[column]
      check(
        Array.isArray(value) &&
          value.length === 1 &&
          typeof value[0] === 'string' &&
          value[0].length > 0,
        'SINGLE',
      )
      row[column] = value[0]
    }
    if (ordinal) {
      const expected =
        ordinal.order === 'ascending' ? snapshot.size + 1 : rows.length - snapshot.size
      check(id > previous && row[ordinal.column] === expected, 'ORDINAL')
      previous = id
      delete row[ordinal.column]
    }
    snapshot.set(id, row)
  }
  return snapshot
}
// Keep ordering local to a list. An entry in two different playlists has
// two distinct memberships. JSON IDs must remain globally unambiguous.
export function combineLists(r: Recipe, scope: Scope, lists: Snapshot[]) {
  check(lists.length === scope.reads.length, 'SCOPE')
  const rows: Snapshot = new Map()
  for (const [i, list] of lists.entries()) {
    const value = scope.reads[i]!.value
    for (const [key, item] of list) {
      check(rows.size < maxRows, 'LIMIT')
      if (r.format === 'lines') {
        const recordId = digest([value, key])
        rows.set(recordId, { ...item, recordId, scope: value })
      } else {
        check(Object.hasOwn(item, scope.column) && item[scope.column] === value, 'SCOPE_COLUMN')
        check(!rows.has(key), 'IDENTITY')
        rows.set(key, item)
      }
    }
  }
  return rows
}
function listHash(rows: Snapshot, r: Recipe) {
  if (r.format === 'lines') return digest([...rows])
  return digest(
    [...rows]
      .sort(([x], [y]) => (x === y ? 0 : x < y ? -1 : 1))
      .map(([id, row]) => [id, canonical(row)]),
  )
}

function hashes(r: Recipe, scope: Scope, rows: Snapshot) {
  return scope.reads.map(({ value }) => {
    const entries = [...rows].filter(([, row]) => row[scope.column] === value)
    return digest([value, listHash(new Map(entries), r)])
  })
}
function fingerprint(rows: Snapshot, r: Recipe) {
  const scope = readScope(r)
  return scope ? digest(hashes(r, scope, rows)) : listHash(rows, r)
}

function difference(r: Recipe, before: Snapshot, after: Snapshot, target?: string) {
  const scope = readScope(r)
  if (!scope) return { before: listHash(before, r), after: listHash(after, r) }
  const a = hashes(r, scope, before),
    b = hashes(r, scope, after)
  const proof = {
    before: digest(a),
    after: digest(b),
    partitions: a.map((old, i) => ({ before: old, after: b[i]! })),
  }
  verifyPartitions(scope, proof, target)
  return proof
}

export function addition(before: Snapshot, after: Snapshot, ordered = false) {
  if (ordered)
    check(
      same(
        [...before.keys()],
        [...after.keys()].filter((id) => before.has(id)),
      ),
      'DELTA',
    )
  check(after.size === before.size + 1, 'DELTA')
  for (const [id, item] of before) check(same(after.get(id), item), 'DELTA')
  const [id, item] = [...after].find(([id]) => !before.has(id))!
  return { id, item }
}

// Only the designated column of the designated existing record may change.
export function replacement(
  before: Snapshot,
  after: Snapshot,
  id: string,
  column: string,
  value: string,
) {
  const target = before.get(id)
  check(
    target &&
      typeof target[column] === 'string' &&
      target[column] !== value &&
      before.size === after.size,
    'DELTA',
  )
  for (const [key, item] of before)
    check(same(after.get(key), key === id ? { ...item, [column]: value } : item), 'DELTA')
}
function commands(root: string, r: Recipe, binary: Binary) {
  const home = join(root, 'state')
  async function command(args: string[]) {
    check((await realpath(home)) === home, 'CHANGED')
    await checkProgram(root, r, binary)
    // All literals come from the owner's reviewed invocation. There is no
    // shell, inherited account environment or model-selected program.
    const job = run(r.executable, args, {
      shell: false,
      encoding: 'buffer',
      cwd: home,
      timeout: 15000,
      maxBuffer: 512 * 1024,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: home,
        LANG: 'C.UTF-8',
        ...(r.timeWindow && { TZ: 'UTC' }),
      },
    })
    job.child.stdin?.end()
    try {
      return (await job).stdout
    } catch {
      throw Error('APP_KIT_COMMAND')
    }
  }
  const scope = readScope(r)
  const queries = scope
    ? scope.reads.map((q) => q.argv)
    : [r.read.filter((t) => typeof t === 'string')]
  const count = r.readback?.count
  async function scan() {
    const lists: Snapshot[] = []
    let bytes = 0
    for (const query of queries) {
      const data = await command(query)
      bytes += data.length
      check(bytes <= 512 * 1024, 'LIMIT')
      lists.push(collection(r, data))
    }
    if (count) {
      const total = await command(count)
      check(bytes + total.length <= 512 * 1024, 'LIMIT')
      const expected = String(lists[0]!.size)
      check(
        ['', '\n', '\r\n'].some((end) => total.equals(Buffer.from(expected + end))),
        'COUNT',
      )
    }
    return scope ? combineLists(r, scope, lists) : lists[0]!
  }
  async function read() {
    const rows = await scan()
    const again = await scan()
    check(
      same(rows, again) && (r.format !== 'lines' || same([...rows.keys()], [...again.keys()])),
      'UNSTABLE',
    )
    return rows
  }
  async function append(before: Snapshot, args: string[], values: Args) {
    check(before.size < maxRows, 'LIMIT')
    check(!queries.some((q) => same(q, args)) && !same(count, args), 'COMMAND')
    await command(args)
    const after = await read()
    const added = addition(before, after, r.format === 'lines')
    if (r.fileDirectory) check([...after.keys()].at(-1) === added.id, 'DELTA')
    return {
      ...added,
      after,
      proof: difference(r, before, after, scope && values[scope.field]),
    }
  }
  async function change(before: Snapshot, id: string, value: string, layout: Mapping) {
    const column = layout.columns.value!
    const prior = before.get(id)
    check(prior && typeof prior[column] === 'string' && prior[column] !== value, 'EDIT')
    const args = render(layout, { recordId: id, value })
    check(!queries.some((q) => same(q, args)), 'COMMAND')
    await command(args)
    const after = await read()
    replacement(before, after, id, column, value)
    return {
      ...difference(r, before, after, scope ? (prior[scope.column] as string) : undefined),
      id: digest(id),
      column,
      from: prior[column],
      to: value,
    }
  }
  return { read, append, change }
}

// A write acknowledgement alone is never evidence. Re-read the collection
// with all reviewed queries, before and after every demonstration.
export async function capture(root: string, recipe: Recipe, binary: Binary) {
  const { read, append, change } = commands(root, recipe, binary)
  const ids: string[] = []
  const trials: Witness[] = []
  for (const example of recipe.examples) {
    const before = await read()
    const previous = trials.at(-1)
    if (!previous) {
      if (recipe.timeWindow?.rejectOverlap) check(!before.size, 'TIME_BASELINE')
      // A CLI may upsert. Reject a conflict anywhere in the batch before issuing any writes.
      if (recipe.fileDirectory)
        for (const { args } of recipe.examples)
          check(!before.has(hash(recipe.fileDirectory + '/' + Object.values(args)[0])), 'IDENTITY')
      if (recipe.readback?.keyInput)
        for (const { args } of recipe.examples)
          check(!before.has(naturalKey(recipe, args)!), 'IDENTITY')
    }
    check(!previous || previous.after === fingerprint(before, recipe), 'UNSTABLE')
    const { proof, id, item } = await append(before, example.argv, example.args)
    if (recipe.readback?.keyInput) check(id === naturalKey(recipe, example.args), 'IDENTITY')
    ids.push(id)
    const values = witnesses(recipe.action.fields, recipe.timeWindow, example.args)
    const added: Witness['added'] = {}
    const seen = new Set<string>()
    for (const [key, value] of Object.entries(item)) {
      if (
        (key === idColumn(recipe) && !recipe.readback?.keyInput) ||
        (typeof value !== 'string' && typeof value !== 'number')
      )
        continue
      const fields = values.get(value)
      if (!fields) continue
      added[key] = value
      for (const name of fields) seen.add(name)
    }
    check(
      Object.keys(example.args).every((name) => seen.has(name)),
      'READBACK',
    )
    trials.push({
      ...proof,
      count: before.size,
      id: digest(id),
      added,
    })
  }
  const changes: Change[] = []
  if (recipe.edit) {
    // Use only IDs of the new demonstration rows. The draft never supplies a target.
    const { mapping } = additions(recipe, trials)
    const layout = {
      argv: editArguments(recipe),
      columns: { recordId: idColumn(recipe), value: mapping.columns[recipe.edit.field]! },
    }
    for (const [i, { value }] of recipe.edit.examples.entries()) {
      const before = await read()
      check(fingerprint(before, recipe) === (changes.at(-1) ?? trials.at(-1))!.after, 'UNSTABLE')
      changes.push(await change(before, ids[i]!, value, layout))
    }
  }
  return derive({ version: 1, recipe, binary, trials, ...(changes.length && { changes }) })
}

export async function searchRecording(root: string, learned: Learned, raw: unknown) {
  const { recipe, binary } = learned.record
  const input = lookupInput(recipe).parse(raw)
  return lookup(learned, await commands(root, recipe, binary).read(), input)
}

// Re-read on approval and again on execution. A stale revision must fail before
// opening a write attempt, even when only hidden metadata has changed.
export async function prepareEdit(root: string, learned: Learned, args: Args) {
  const { recipe, binary } = learned.record
  const layout = learned.edit
  check(layout && recipe.edit, 'EDIT')
  const id = args.recordId!,
    value = args.value!
  const { read, change } = commands(root, recipe, binary)
  const before = await read()
  const item = before.get(id)
  const current = item && projectRecord(learned, id, item)
  check(current && current.revision === args.revision, 'STALE_RECORD')
  const field = recipe.edit.field
  return {
    current,
    async apply() {
      if (current.fields[field] === value) return { status: 'already_present', id }
      await change(before, id, value, layout)
      return { status: 'verified', id }
    },
  }
}
export async function prepareAppend(root: string, learned: Learned, args: Args) {
  const {
    mapping,
    record: { recipe, binary },
  } = learned
  const { read, append } = commands(root, recipe, binary)
  const values = argumentSchema(recipe).parse(args)
  const range = timeOf(recipe, values, mapping)
  const matches = (row: Item) =>
    Object.entries(mapping.columns).every(([key, column]) => row[column] === values[key])
  const before = await read()
  const key = naturalKey(recipe, values)
  const prior: string[] = []
  let conflict = false
  for (const [id, raw] of before) {
    const row = normalized(mapping, raw)
    check(
      Object.values(mapping.columns).every((column) => typeof row[column] === 'string'),
      'COLUMN',
    )
    if (matches(row)) prior.push(id)
    else if (key === id) throw Error('APP_KIT_IDENTITY')
    else if (
      range &&
      recipe.timeWindow?.rejectOverlap &&
      overlaps(range, observedTime(recipe, mapping, row)!)
    )
      conflict = true
  }
  check(prior.length <= 1, 'AMBIGUOUS_RECORD')
  check(!conflict || prior.length === 1, 'TIME_CONFLICT')
  return {
    range,
    async apply() {
      if (prior[0]) return { status: 'already_present', id: prior[0] }
      const { id, item } = await append(before, render(mapping, values), values)
      check(matches(normalized(mapping, item)), 'READBACK')
      return { status: 'verified', id }
    },
  }
}
