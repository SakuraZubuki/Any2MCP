import assert from 'node:assert/strict'
import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Command } from 'commander'
import { commands } from '../walkthrough/support.mjs'
import { pythonChecks, pythonModule, verifyProfiles } from './validate.mjs'

// Each row is a fixed demonstration, with independent answers in validate.mjs.
// The last row per tool is withheld from method and field selection.
function lesson(name, inputs, outputs, rows, candidates = [name.slice(3)]) {
  const object = (keys, values) => Object.fromEntries(keys.map((k, i) => [k, values[i]]))
  const examples = rows.map((row) => {
    assert.equal(row.length, inputs.length + outputs.length)
    return { input: object(inputs, row), output: object(outputs, row.slice(inputs.length)) }
  })
  const [, fresh] = pythonChecks[name]
  for (const e of examples) assert.notDeepEqual(e.input, fresh)
  return { name, candidates, examples }
}
const rounding = ['ceil', 'floor', 'trunc']
const properties = ['category', 'east_asian_width', 'combining']
const plan = [
  lesson(
    'py_weekday',
    ['year', 'month', 'day'],
    ['weekday'],
    [
      ['2024', '2', '29', '3'],
      ['2023', '1', '15', '6'],
      ['2000', '1', '1', '5'],
    ],
  ),
  lesson(
    'py_hsv_to_rgb',
    ['hue', 'saturation', 'value'],
    ['red', 'green', 'blue'],
    [
      ['0.75', '0.5', '1', '0.75', '0.5', '1.0'],
      ['0.25', '1', '0.75', '0.375', '0.75', '0.0'],
      ['0.5', '0.25', '0.5', '0.375', '0.5', '0.5'],
      ['0', '1', '0.875', '0.875', '0.0', '0.0'],
    ],
  ),

  lesson(
    'py_isleap',
    ['year'],
    ['leap'],
    [
      ['1900', 'false'],
      ['2000', 'true'],
      ['2024', 'true'],
    ],
  ),
  lesson(
    'py_monthrange',
    ['month', 'year'],
    ['firstWeekday', 'days'],
    [
      ['2', '2019', '4', '28'],
      ['11', '2021', '0', '30'],
      ['2', '2024', '3', '29'],
    ],
  ),
  lesson(
    'py_category',
    ['character'],
    ['category'],
    [
      ['A', 'Lu'],
      ['水', 'Lo'],
      ['9', 'Nd'],
    ],
    properties,
  ),
  lesson(
    'py_east_asian_width',
    ['character'],
    ['widthClass'],
    [
      ['A', 'Na'],
      ['界', 'W'],
      ['ｱ', 'H'],
    ],
    properties,
  ),
  lesson(
    'py_combining',
    ['character'],
    ['classCode'],
    [
      ['\u0301', '230'],
      ['\u0327', '202'],
      ['A', '0'],
    ],
    properties,
  ),
  lesson(
    'py_normalize',
    ['text', 'form'],
    ['normalized'],
    [
      ['Cafe\u0301', 'NFC', 'Café'],
      ['ﬁeld', 'NFKC', 'field'],
      ['É', 'NFD', 'E\u0301'],
    ],
  ),
  lesson(
    'py_rgb_to_hsv',
    ['red', 'green', 'blue'],
    ['hue', 'saturation', 'value'],
    [
      ['0.75', '0.5', '1', '0.75', '0.5', '1.0'],
      ['0.375', '0.75', '0', '0.25', '1.0', '0.75'],
      ['0.5', '1', '1', '0.5', '0.5', '1.0'],
    ],
    ['rgb_to_hls', 'rgb_to_hsv'],
  ),
  lesson(
    'py_ceil',
    ['number'],
    ['integer'],
    [
      ['-4.1', '-4'],
      ['2.2', '3'],
      ['10', '10'],
    ],
    rounding,
  ),
  lesson(
    'py_floor',
    ['number'],
    ['integer'],
    [
      ['-4.1', '-5'],
      ['2.2', '2'],
      ['10', '10'],
    ],
    rounding,
  ),
  lesson(
    'py_trunc',
    ['number'],
    ['integer'],
    [
      ['-4.1', '-4'],
      ['2.2', '2'],
      ['10', '10'],
    ],
    rounding,
  ),
  lesson(
    'py_sqrt',
    ['number'],
    ['root'],
    [
      ['2.25', '1.5'],
      ['9', '3.0'],
      ['81', '9.0'],
    ],
    ['sqrt', 'fabs'],
  ),
  lesson(
    'py_fabs',
    ['number'],
    ['magnitude'],
    [
      ['-1.25', '1.25'],
      ['-8.5', '8.5'],
      ['2', '2.0'],
    ],
    ['sqrt', 'fabs'],
  ),
  lesson(
    'py_degrees',
    ['radians'],
    ['degrees'],
    [
      ['1', '57.29577951308232'],
      ['-1', '-57.29577951308232'],
      ['2', '114.59155902616465'],
    ],
    ['degrees', 'radians'],
  ),
  lesson(
    'py_radians',
    ['degrees'],
    ['radians'],
    [
      ['180', '3.141592653589793'],
      ['90', '1.5707963267948966'],
      ['-90', '-1.5707963267948966'],
    ],
    ['degrees', 'radians'],
  ),
  lesson(
    'py_asin',
    ['ratio'],
    ['radians'],
    [
      ['0', '0.0'],
      ['1', '1.5707963267948966'],
      ['-1', '-1.5707963267948966'],
    ],
    ['asin', 'acos', 'atan'],
  ),
  lesson(
    'py_acos',
    ['ratio'],
    ['radians'],
    [
      ['0', '1.5707963267948966'],
      ['1', '0.0'],
      ['-1', '3.141592653589793'],
    ],
    ['asin', 'acos', 'atan'],
  ),
  lesson(
    'py_atan',
    ['ratio'],
    ['radians'],
    [
      ['0', '0.0'],
      ['1', '0.7853981633974483'],
      ['-1', '-0.7853981633974483'],
    ],
    ['asin', 'acos', 'atan'],
  ),
  lesson(
    'py_atan2',
    ['x', 'y'],
    ['radians'],
    [
      ['1', '0', '0.0'],
      ['0', '1', '1.5707963267948966'],
      ['-1', '0', '3.141592653589793'],
    ],
  ),
]
export const pythonNames = plan.map((t) => t.name)
assert.deepEqual([...pythonNames].sort(), Object.keys(pythonChecks).sort())
export const pythonModules = [...new Set(pythonNames.map(pythonModule))]
const authorize = (flag, names) => names.flatMap((n) => [flag, n])
const sources = authorize('--allow-python', pythonModules)
const flags = [...sources, ...authorize('--allow-function', pythonNames)]
const kit = 'py-tools'
async function generate(run, save) {
  const approved = new Map()
  for (const source of pythonModules) {
    const view = await run('inspect-python', source)
    assert.equal(view.authorization, 'none')
    approved.set(source, view)
  }
  const tools = plan.map((row) => {
    const view = approved.get(pythonModule(row.name))
    for (const fn of row.candidates)
      assert.ok(
        view.methods.some((m) => m.name === fn),
        fn + ' unavailable in ' + pythonModule(row.name),
      )
    return { ...row, snapshot: view.sourceDigest }
  })
  const file = 'python-plan.json'
  await save(file, { version: 1, tools })
  const review = await run('preview-python-kit', file, ...sources)
  assert.equal(review.authorization, 'none')
  assert.ok(review.upperBound <= 1024)
  assert.deepEqual(
    review.tools.map((t) => t.name),
    pythonNames,
  )
  await save('python-preview.json', review)
  const result = await run(
    'learn-python-kit',
    file,
    ...sources,
    '--expect-plan',
    review.planDigest,
    '--confirm-python',
    '--out',
    kit,
  )
  assert.equal(result.planDigest, review.planDigest)
  assert.equal(result.authorization, 'none')
  assert.deepEqual(
    result.tools.map((t) => t.name),
    pythonNames,
  )
  for (const [i, t] of result.tools.entries()) {
    assert.equal(t.method, t.name.slice(3))
    assert.equal(t.sourceDigest, tools[i].snapshot)
    assert.equal(t.training, tools[i].examples.length - 1)
    assert.equal(t.heldOut, 1)
  }
  await save('python-kit.json', result)
  return result
}

// Keep the original kit intact. Only move approved filenames into the fresh
// combined catalog and never overwrite a declaration from another provider.
export async function includePython(root, run, save) {
  await generate(run, save)
  for (const name of pythonNames)
    await copyFile(
      join(root, kit, name + '.json'),
      join(root, 'tools', name + '.json'),
      constants.COPYFILE_EXCL,
    )
  return flags
}

async function main() {
  const opts = new Command()
    .requiredOption('--out <new-folder>')
    .option('--installed')
    .parse()
    .opts()
  const directory = resolve(opts.out)
  await mkdir(dirname(directory), { mode: 0o700, recursive: true })
  await mkdir(directory, { mode: 0o700 })
  const root = await realpath(directory)
  const { run, read, save } = commands(root, opts.installed)
  const learned = await generate(run, save)
  await assert.rejects(
    run('preview-python-kit', 'python-plan.json', ...sources.slice(2)),
    /PYTHON_KIT_SCOPE/,
  )
  const wrong = (learned.planDigest[0] === '0' ? '1' : '0') + learned.planDigest.slice(1)
  await assert.rejects(
    run(
      'learn-python-kit',
      'python-plan.json',
      ...sources,
      '--expect-plan',
      wrong,
      '--confirm-python',
      '--out',
      'refused',
    ),
    /PYTHON_KIT_CHANGED/,
  )
  await assert.rejects(lstat(join(root, 'refused')), { code: 'ENOENT' })
  const report = await run(
    'export-profiles',
    '--tools',
    kit,
    '--out',
    'profiles',
    '--pin',
    learned.pin,
    ...flags,
  )
  assert.equal(report.total, pythonNames.length)
  assert.equal(report.pin, learned.pin)
  const { records } = await read('profiles/index.json')
  assert.deepEqual(records.map((r) => r.name).sort(), [...pythonNames].sort())
  const trials = await verifyProfiles(records, read)
  await save('trials.json', trials)
  const summary = {
    total: report.total,
    modules: pythonModules,
    pin: report.pin,
    planDigest: learned.planDigest,
    upperBound: (await read('python-preview.json')).upperBound,
    verified: trials.length,
    rejected: ['missing-module', 'stale-plan'],
  }
  await save('checks.json', summary)
  console.log(JSON.stringify(summary, null, 2))
}

const entry = process.argv[1] && (await realpath(process.argv[1]).catch(() => undefined))
if (entry && import.meta.url === pathToFileURL(entry).href) await main()
