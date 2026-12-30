// Data-only extensions to the v0.3 catalog. No process arguments come from a caller.
import type { Example, Pack, Recipe, ResultKind } from './catalog.js'

function rowAction(
  operation: string,
  description: string,
  example: Example,
  lineCheck?: Recipe['lineCheck'],
): Recipe {
  return { operation, description, input: 'records', result: 'records', example, lineCheck }
}

function choices(values: number[], build: (n: number) => Example) {
  return Object.fromEntries(values.map((value) => [String(value), build(value)]))
}

function limit(fromEnd: boolean): Recipe {
  const rows = Array.from({ length: 51 }, (_, i) => 'row ' + (i + 1) + '\n')
  return {
    operation: 'lines',
    lineCheck: fromEnd ? 'tail' : 'head',
    description: 'Take the ' + (fromEnd ? 'last' : 'first') + ' N lines. Uses LF endings.',
    input: 'records',
    result: 'records',
    parameter: 'limit',
    variants: choices([1, 3, 5, 10, 20, 50], (n) => ({
      args: ['-n', String(n)],
      sample: rows.join(''),
      expected: (fromEnd ? rows.slice(-n) : rows.slice(0, n)).join(''),
    })),
  }
}

export const codepoints: Recipe = {
  operation: 'codepoints',
  description: 'Count Unicode code points, including combining marks and line breaks.',
  input: 'text',
  result: 'codepoints',
  example: { args: ['-m'], sample: 'e\u0301🌍', expected: '3' },
}
export const numeric = rowAction(
  'numeric',
  'Sort plain decimal lines numerically, preserving the order of ties.',
  {
    args: ['-s', '-n'],
    sample: '10\n-2\n3.5\n3.50',
    expected: '-2\n3.5\n3.50\n10\n',
  },
)

const numbers = [1, 2, 3, 4, 5, 6, 7, 8]
const table = numbers.map(String).join('\t')
export const linePacks: Pack[] = [
  { pack: 'head', recipes: [limit(false)] },
  {
    pack: 'tail',
    recipes: [
      limit(true),
      rowAction('no_header', 'Remove the first line, e.g. a tabular header.', {
        args: ['-n', '+2'],
        sample: 'id\n42\n7',
        expected: '42\n7\n',
      }),
      rowAction('reverse', 'Reverse line order while keeping each line intact (BSD tail).', {
        args: ['-r'],
        sample: 'A\n\nB',
        expected: 'B\n\nA\n',
      }),
    ],
  },
  {
    pack: 'rev',
    recipes: [
      rowAction(
        'lines',
        'Reverse Unicode code points within each line. Combining sequences can split.',
        { args: [], sample: 'a🌎\n雪b', expected: '🌎a\nb雪\n' },
        'rev',
      ),
    ],
  },
  {
    pack: 'nl',
    recipes: [
      rowAction(
        'lines',
        'Number every line starting from one, with a four-column index and a tab.',
        {
          args: ['-b', 'a', '-n', 'rn', '-w', '4', '-s', '\t', '-d', '\x1f\x1f'],
          sample: 'a\n\nb',
          expected: '   1\ta\n   2\t\n   3\tb\n',
        },
        'nl',
      ),
    ],
  },
  {
    pack: 'cut',
    recipes: [
      {
        operation: 'tsv_column',
        description:
          'Extract one numbered field from a rectangular tab-separated table, including its header.',
        input: 'records',
        result: 'records',
        parameter: 'column',
        variants: choices(numbers, (n) => ({
          args: ['-f', String(n)],
          sample: table,
          expected: n + '\n',
        })),
      },
      rowAction(
        'tsv_drop_first',
        'Remove the first field from a rectangular tab-separated table.',
        {
          args: ['-f', '2-'],
          sample: 'a\tb\tc\nx\t\tz',
          expected: 'b\tc\n\tz\n',
        },
      ),
    ],
  },
  {
    pack: 'paste',
    recipes: [
      rowAction(
        'tsv_row',
        'Join a list of plain lines as one tab-separated row. Empty lines count as cells.',
        {
          args: ['-s', '-d', '\t', '-'],
          sample: 'a\n\nc',
          expected: 'a\t\tc\n',
        },
      ),
      {
        operation: 'tsv_grid',
        description:
          'Group plain lines into rows of two, three or four TSV cells. Pad an incomplete row with empty cells.',
        input: 'records',
        result: 'records',
        parameter: 'columns',
        variants: {
          '2': { args: ['-d', '\t', '-', '-'], sample: 'a\nb\nc', expected: 'a\tb\nc\t\n' },
          '3': {
            args: ['-d', '\t', '-', '-', '-'],
            sample: 'a\nb\nc\nd',
            expected: 'a\tb\tc\nd\t\t\n',
          },
          '4': {
            args: ['-d', '\t', '-', '-', '-', '-'],
            sample: 'a\nb\nc\nd\ne',
            expected: 'a\tb\tc\td\ne\t\t\t\n',
          },
        },
      },
    ],
  },
  {
    pack: 'fold',
    recipes: [
      {
        operation: 'wrap',
        description:
          'Wrap text to a selected display width, preferring word breaks. Exact columns depend on the local implementation.',
        input: 'records',
        result: 'wrap',
        parameter: 'width',
        variants: choices([40, 72, 80], (width) => ({
          args: ['-s', '-w', String(width)],
          sample: 'x'.repeat(width + 1),
          expected: 'x'.repeat(width) + '\nx\n',
        })),
      },
    ],
  },
]

function icu(rule: string, sample: string, expected: string): Example {
  return { args: ['-f', 'UTF-8', '-t', 'UTF-8', '-x', rule], sample, expected }
}
function language(
  operation: string,
  description: string,
  parameter: string,
  variants: Record<string, Example>,
  result: ResultKind = 'transliterated',
): Recipe {
  return { operation, description, parameter, variants, input: 'text', result }
}

export const unicodePacks: Pack[] = [
  {
    pack: 'iconv',
    recipes: [
      language(
        'mac',
        'Convert canonical Unicode composition to or from the local UTF-8-MAC encoding.',
        'direction',
        {
          to_mac: {
            args: ['-f', 'UTF-8', '-t', 'UTF-8-MAC'],
            sample: 'Café 雪',
            expected: 'Cafe\u0301 雪',
          },
          from_mac: {
            args: ['-f', 'UTF-8-MAC', '-t', 'UTF-8'],
            sample: 'Cafe\u0301 雪',
            expected: 'Café 雪',
          },
        },
        'mac',
      ),
    ],
  },
  {
    pack: 'uconv',
    recipes: [
      language(
        'normalize',
        'Apply a Unicode normalization form. Compatibility forms can change visual distinctions.',
        'form',
        {
          NFC: icu('NFC', 'Cafe\u0301', 'Café'),
          NFD: icu('NFD', 'Café', 'Cafe\u0301'),
          NFKC: icu('NFKC', '① Ａ Café', '1 A Café'),
          NFKD: icu('NFKD', '① Ａ Café', '1 A Cafe\u0301'),
        },
        'normalized',
      ),
      language(
        'case',
        'Change Unicode letter case with locale-independent rules.',
        'direction',
        {
          upper: icu('Any-Upper', 'Café Straße', 'CAFÉ STRASSE'),
          lower: icu('Any-Lower', 'ÄÖΣ', 'äöς'),
        },
        'lettercase',
      ),
      language(
        'chinese',
        'Convert Chinese characters to simplified or traditional forms. Review ambiguous words.',
        'target',
        {
          simplified: icu('Traditional-Simplified', '繁體中文 電腦', '繁体中文 电脑'),
          traditional: icu('Simplified-Traditional', '汉字 快乐', '漢字 快樂'),
        },
      ),
      language('kana', 'Convert Japanese kana to hiragana or katakana.', 'target', {
        hiragana: icu('Katakana-Hiragana', 'アイウエオ', 'あいうえお'),
        katakana: icu('Hiragana-Katakana', 'こんにちは', 'コンニチハ'),
      }),
      language(
        'width',
        'Convert text between half-width and full-width forms where ICU supports it.',
        'target',
        {
          half: icu('Fullwidth-Halfwidth', 'ＡＢＣ１２３アイ', 'ABC123ｱｲ'),
          full: icu('Halfwidth-Fullwidth', 'ABC123 ｶﾀｶﾅ', 'ＡＢＣ１２３　カタカナ'),
        },
      ),
      {
        operation: 'latin_ascii',
        description:
          'Fold Latin diacritics and typographic punctuation toward ASCII. Other scripts may remain.',
        input: 'text',
        result: 'transliterated',
        example: icu('Latin-ASCII', 'Café — Noël 雪', 'Cafe - Noel 雪'),
      },
    ],
  },
]
