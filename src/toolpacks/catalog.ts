import { codepoints, numeric, linePacks, unicodePacks } from './text.js'

// Reviewed recipes. Names point into this table, never to command lines from an MCP client.
export type InputKind = 'text' | 'json' | 'object' | 'array' | 'container' | 'records'
export type ResultKind =
  | 'verbatim'
  | 'count'
  | 'json'
  | 'jsonl'
  | 'paragraph'
  | 'html'
  | 'rtf'
  | 'plist'
  | 'records'
  | 'codepoints'
  | 'wrap'
  | 'mac'
  | 'normalized'
  | 'lettercase'
  | 'transliterated'

export interface Example {
  args: readonly string[]
  sample: string
  expected: string
}

export type Recipe = {
  operation: string
  lineCheck?: 'head' | 'tail' | 'rev' | 'nl'
  description: string
  input: InputKind
  result: ResultKind
} & ({ example: Example } | { parameter: string; variants: Record<string, Example> })

export type Pack = { pack: string; recipes: Recipe[] }

function unary(
  operation: string,
  description: string,
  args: string[],
  sample: string,
  expected: string,
  input: InputKind = 'text',
  result: ResultKind = 'verbatim',
): Recipe {
  return { operation, description, input, result, example: { args, sample, expected } }
}

function document(format: 'html' | 'rtf') {
  return unary(
    'plain_to_' + format,
    'Convert plain UTF-8 text to ' + format.toUpperCase() + ' markup.',
    [
      '-convert',
      format,
      '-stdin',
      '-format',
      'txt',
      '-inputencoding',
      'UTF-8',
      '-noload',
      '-nostore',
      '-strip',
      '-stdout',
    ],
    'Any2MCP',
    'Any2MCP',
    'text',
    format,
  )
}

const unsorted = 'z\na\nz\n'
const neighbors = 'a\na\nb\na\n'
const record = '{"b":2,"a":1}'

export const catalog: readonly Pack[] = [
  {
    pack: 'jq',
    recipes: [
      unary(
        'pretty',
        'Format a single JSON value with sorted object keys.',
        ['-S', '.'],
        record,
        '{\n  "a": 1,\n  "b": 2\n}',
        'json',
        'json',
      ),
      unary(
        'compact',
        'Minify one JSON value.',
        ['-c', '.'],
        '[1, true, null]',
        '[1,true,null]',
        'json',
        'json',
      ),
      unary(
        'keys',
        'List the sorted top-level keys of a JSON object as a JSON array.',
        ['-c', 'keys'],
        record,
        '["a","b"]',
        'object',
        'json',
      ),
      unary(
        'array_to_lines',
        'Convert a JSON array to newline-delimited JSON.',
        ['-c', '.[]'],
        '[{"x":1},false]',
        '{"x":1}\nfalse',
        'array',
        'jsonl',
      ),
    ],
  },
  {
    pack: 'wc',
    recipes: [
      unary(
        'lines',
        'Count newline characters, excluding an unterminated last line.',
        ['-l'],
        'one\ntwo',
        '1',
        'text',
        'count',
      ),
      unary(
        'words',
        'Count whitespace-delimited words using the C locale.',
        ['-w'],
        'one two\nthree',
        '3',
        'text',
        'count',
      ),
      unary(
        'bytes',
        'Count bytes of the UTF-8 input without adding a newline.',
        ['-c'],
        'a雪',
        '4',
        'text',
        'count',
      ),
      codepoints,
    ],
  },
  {
    pack: 'sort',
    recipes: [
      unary('lines', 'Sort text lines in ascending byte order.', [], unsorted, 'a\nz\nz\n'),
      unary('reverse', 'Sort text lines in descending byte order.', ['-r'], unsorted, 'z\nz\na\n'),
      unary(
        'unique',
        'Sort lines in byte order and remove duplicates.',
        ['-u'],
        unsorted,
        'a\nz\n',
      ),
      numeric,
    ],
  },
  {
    pack: 'uniq',
    recipes: [
      unary(
        'adjacent',
        'Collapse adjacent equal lines. Preserve order.',
        [],
        neighbors,
        'a\nb\na\n',
      ),
      unary('repeated', 'Show one line per run of adjacent duplicates.', ['-d'], neighbors, 'a\n'),
      unary('singletons', 'Keep runs containing just one line.', ['-u'], neighbors, 'b\na\n'),
    ],
  },
  {
    pack: 'tr',
    recipes: [
      {
        operation: 'ascii_case',
        description: 'Change ASCII case, preserving non-ASCII text.',
        input: 'text',
        result: 'verbatim',
        parameter: 'direction',
        variants: {
          upper: { args: ['[:lower:]', '[:upper:]'], sample: 'MiXeD 雪', expected: 'MIXED 雪' },
          lower: { args: ['[:upper:]', '[:lower:]'], sample: 'MiXeD 雪', expected: 'mixed 雪' },
        },
      },
      unary(
        'squeeze_blanks',
        'Replace each run of ASCII spaces and tabs by one space.',
        ['-s', '[:blank:]', ' '],
        'a\tb  c\n',
        'a b c\n',
      ),
    ],
  },
  {
    pack: 'expand',
    recipes: [
      {
        operation: 'tabs',
        description: 'Expand tabs in text at a chosen column interval.',
        input: 'text',
        result: 'verbatim',
        parameter: 'width',
        variants: {
          '2': { args: ['-t', '2'], sample: 'a\tb', expected: 'a b' },
          '4': { args: ['-t', '4'], sample: 'a\tb', expected: 'a   b' },
          '8': { args: ['-t', '8'], sample: 'a\tb', expected: 'a       b' },
        },
      },
    ],
  },
  {
    pack: 'unexpand',
    recipes: [
      unary(
        'leading',
        'Compress leading spaces to eight-column tab stops.',
        [],
        '        b\n',
        '\tb\n',
      ),
    ],
  },
  {
    pack: 'fmt',
    recipes: [
      unary(
        'paragraphs',
        'Reflow plain text paragraphs to 72 columns.',
        ['-w', '72'],
        'Hello\nworld\n',
        'Hello world\n',
        'text',
        'paragraph',
      ),
    ],
  },
  {
    pack: 'column',
    recipes: [
      unary(
        'align_tsv',
        'Align a simple tab-separated table for display. Empty cells may collapse.',
        ['-t', '-s', '\t'],
        'x\ty\na\tb\n',
        'x  y\na  b\n',
        'text',
        'paragraph',
      ),
    ],
  },
  {
    pack: 'plutil',
    recipes: [
      unary(
        'json_to_xml',
        'Convert a JSON object or array of property-list values to XML plist.',
        ['-convert', 'xml1', '-o', '-', '--', '-'],
        '{"Any2MCP":1}',
        '<key>Any2MCP</key>',
        'container',
        'plist',
      ),
    ],
  },
  { pack: 'textutil', recipes: [document('html'), document('rtf')] },
  ...linePacks,
  ...unicodePacks,
]
