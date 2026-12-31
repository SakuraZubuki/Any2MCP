import assert from 'node:assert/strict'
import { validation as calc } from '../calc/validation.mjs'
import { examples } from '../../test/fixtures/pack-examples.mjs'
import { validation as units } from '../units/validation.mjs'
import { validation } from '../icu/validation.mjs'
import { checkScope, jsdocEntries, jsdocTrial } from '../jsdoc/kit.mjs'
import { sheetEntries, sheetTrial } from './sheet.mjs'
import { using } from '../walkthrough/support.mjs'

const same = (expected) => (actual) => assert.deepEqual(actual, expected)
const text = (input, value) => [{ text: input }, same({ text: value })]
// Independent, hand-written inputs. These are not sent to the kit learner.
// The first slot also fixes the ONLY module each profile may approve.
export const pythonChecks = {
  py_weekday: ['calendar', { year: '2025', month: '3', day: '10' }, { weekday: '0' }],
  py_hsv_to_rgb: [
    'colorsys',
    { hue: '0.5', saturation: '0.5', value: '0.75' },
    { red: '0.375', green: '0.75', blue: '0.75' },
  ],

  py_isleap: ['calendar', { year: '2100' }, { leap: 'false' }],
  py_monthrange: ['calendar', { month: '2', year: '2000' }, { firstWeekday: '1', days: '29' }],
  py_category: ['unicodedata', { character: '🧭' }, { category: 'So' }],
  py_east_asian_width: ['unicodedata', { character: 'Ａ' }, { widthClass: 'F' }],
  py_combining: ['unicodedata', { character: '\u0323' }, { classCode: '220' }],
  py_normalize: ['unicodedata', { text: '１２K', form: 'NFKC' }, { normalized: '12K' }],
  py_rgb_to_hsv: [
    'colorsys',
    { red: '1', green: '0.5', blue: '0.5' },
    { hue: '0.0', saturation: '0.5', value: '1.0' },
  ],
  py_ceil: ['math', { number: '2.562' }, { integer: '3' }],
  py_floor: ['math', { number: '-8.75' }, { integer: '-9' }],
  py_trunc: ['math', { number: '-7.8' }, { integer: '-7' }],
  py_sqrt: ['math', { number: '6.25' }, { root: '2.5' }],
  py_fabs: ['math', { number: '-32' }, { magnitude: '32.0' }],
  py_degrees: ['math', { radians: '0.5' }, { degrees: '28.64788975654116' }],
  py_radians: ['math', { degrees: '45' }, { radians: '0.7853981633974483' }],
  py_asin: ['math', { ratio: '0.5' }, { radians: '0.5235987755982989' }],
  py_acos: ['math', { ratio: '0.5' }, { radians: '1.0471975511965979' }],
  py_atan: ['math', { ratio: '0.5' }, { radians: '0.4636476090008061' }],
  py_atan2: ['math', { x: '0', y: '-1' }, { radians: '-1.5707963267948966' }],
}
export function pythonModule(name) {
  assert.ok(Object.hasOwn(pythonChecks, name))
  return 'stdlib:' + pythonChecks[name][0]
}
const documents = {
  json: ['{\n"brand":"碧蓝"\n}', 'brand', '{\n  "brand": "碧蓝"\n}'],
  css: ['.crate{\ncolor:blue;\n}', '.crate', '.crate {\n  color: blue;\n}'],
  html: [
    '<section>\n<p>Warehouse</p>\n</section>',
    'section',
    '<section>\n  <p>Warehouse</p>\n</section>',
  ],
}
export function example({ provider, name }) {
  switch (provider) {
    case 'sheet': {
      const [input, expected] = sheetTrial(name)
      return [input, same(expected)]
    }
    case 'jsdoc': {
      const entry = jsdocEntries('').find((e) => e.name === name)
      assert.ok(entry, name)
      const [input, expected] = jsdocTrial(entry)
      return [input, same(expected)]
    }
    case 'python': {
      const [, input, expected] = pythonChecks[name]
      // Inverse trig results may differ by one final bit across libm builds.
      if (['py_asin', 'py_acos', 'py_atan'].includes(name))
        return [
          input,
          (r) => {
            assert.deepEqual(Object.keys(r), ['radians'])
            assert.ok(Math.abs(Number(r.radians) - Number(expected.radians)) < 1e-14)
          },
        ]
      return [input, same(expected)]
    }
    case 'pack': {
      const [input, expected] = examples[name]
      return [
        input,
        (r) =>
          typeof expected === 'string'
            ? assert.equal(r.text, expected)
            : assert.match(r.text, expected),
      ]
    }
    case 'raster':
      if (name === 'read_mark') return [{ image: 'label7' }, same({ serial: '8927' })]
      assert.equal(name, 'measure')
      return [{ image: 'label5' }, same({ wide: '320', tall: '146', area: '46720' })]
    case 'calc': {
      const [input, expected] = calc[name]
      return [input, same(expected)]
    }
    case 'units': {
      const [input, expected] = units[name]
      return [{ value: input }, same({ value: expected })]
    }
    case 'icu':
      return text(...validation[name])
    case 'dataset':
      return [
        { key: 'BOX-105' },
        same({ value_1: 'H-20', value_2: '499', value_3: 'H-30', value_4: '185' }),
      ]
    case 'peer':
      if (name === 'delivery_zone') return [{ hall: 'H-40' }, same({ zone: 'South', days: '4' })]
      assert.equal(name, 'freight_cost')
      return [{ zone: 'South', grams: '2275' }, same({ cents: '1500' })]
    case 'lsp': {
      const [, language, operation] = name.split('_')
      const [input, first, formatted] = documents[language]
      if (operation === 'format') return text(input, formatted)
      if (operation === 'symbols')
        return [{ text: input }, (r) => assert.equal(JSON.parse(r.result)[0].name, first)]
      assert.equal(operation, 'folds')
      return [
        { text: input },
        (r) => assert.deepEqual(JSON.parse(r.result), [{ startLine: 0, endLine: 1 }]),
      ]
    }
    case 'help': {
      const input = { text: name.endsWith('_unquote_text') ? '"西站"' : '{"zone":"南","fee":740}' }
      if (name.endsWith('_indent')) input.width = '4'
      return [
        input,
        (r) => {
          if (name.endsWith('_unquote_text')) assert.equal(r.text, '西站')
          else if (name.endsWith('_quote_text')) assert.equal(JSON.parse(r.text), input.text)
          else assert.deepEqual(JSON.parse(r.text), JSON.parse(input.text))
        },
      ]
    }
    case 'office': {
      if (name === 'office_text_statistics')
        return [{ text: 'Cargo table' }, (r) => assert.equal(r.characters, '11')]
      if (name === 'office_text_to_html')
        return [{ text: 'Cargo table' }, (r) => assert.match(r.text, /Cargo table/)]
      const table = 'Bin\tItem\n0012\tRibbon'
      if (name === 'office_tsv_to_csv') return text(table, '"Bin","Item"\n"0012","Ribbon"\n')
      assert.equal(name, 'office_tsv_to_html')
      return [{ text: table }, (r) => assert.match(r.text, /<td>0012<\/td><td>Ribbon<\/td>/)]
    }
    case 'pandoc':
      return text(
        name === 'pandoc_html_to_plain' ? '<b>Cargo list</b>' : '**Cargo list**',
        'Cargo list',
      )
    default:
      assert.fail(name)
  }
}

// Operate on the local configurations just generated by this run. Never take
// transport commands or input examples from a remote catalog.
export async function verifyProfiles(records, read, root) {
  const results = []
  async function trial(record) {
    const { name } = record
    const cfg = await read('profiles/' + record.file)
    const service = cfg.mcpServers['a2m_' + name]
    const [input, check] = example(record)
    const permissions = (flag) => service.args.filter((_, i) => service.args[i - 1] === flag)
    if (record.provider === 'sheet') {
      const entry = sheetEntries(root).find((e) => e.name === name)
      assert.ok(entry)
      assert.deepEqual(permissions('--only'), [name])
      assert.deepEqual(permissions('--pin'), [record.pin])
      assert.deepEqual(permissions('--allow-sheet'), [entry.file])
      assert.deepEqual(permissions('--allow-sheet-tool'), [name])
      assert.deepEqual(service.args.filter((v) => v.startsWith('--allow-')).sort(), [
        '--allow-sheet',
        '--allow-sheet-tool',
      ])
    } else {
      assert.deepEqual(permissions('--allow-sheet'), [])
      assert.deepEqual(permissions('--allow-sheet-tool'), [])
    }
    if (record.provider === 'jsdoc') {
      const entry = jsdocEntries(root).find((e) => e.name === name)
      assert.ok(entry)
      checkScope(service, [entry], record.pin)
    } else {
      assert.deepEqual(permissions('--allow-jsdoc'), [])
      assert.deepEqual(permissions('--allow-export'), [])
    }
    const python = record.provider === 'python'
    assert.deepEqual(permissions('--allow-python'), python ? [pythonModule(name)] : [])
    assert.deepEqual(permissions('--allow-function'), python ? [name] : [])
    if (python) {
      assert.deepEqual(permissions('--only'), [name])
      assert.deepEqual(permissions('--pin'), [record.pin])
      assert.deepEqual(service.args.filter((v) => v.startsWith('--allow-')).sort(), [
        '--allow-function',
        '--allow-python',
      ])
    }
    const needed =
      record.provider !== 'raster'
        ? []
        : name === 'read_mark'
          ? ['tesseract']
          : ['magick', 'exiftool', 'sips']
    assert.deepEqual(permissions('--allow-reader'), needed)
    assert.equal(permissions('--allow-images').length, needed.length ? 1 : 0)
    return using(service, async ({ client, call }) => {
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        [name],
      )
      const output = await call(name, input)
      check(output)
      return { name, input, output }
    })
  }
  // Give native programs that start helpers or run several version checks
  // their own slot. Keep the normal deadlines and never retry a failed call.
  const exclusive = (record) => ['icu', 'office', 'calc', 'sheet'].includes(record.provider)
  for (let i = 0; i < records.length;) {
    const page = [records[i]]
    if (!exclusive(records[i])) {
      for (const next of records.slice(i + 1, i + 3)) {
        if (exclusive(next)) break
        page.push(next)
      }
    }
    const batch = await Promise.allSettled(page.map(trial))
    for (const [k, r] of batch.entries()) {
      if (r.status === 'rejected')
        throw new Error('Profile verification failed for ' + records[i + k].name, {
          cause: r.reason,
        })
      results.push(r.value)
    }
    i += page.length
  }
  return results
}
