import { access, readFile, realpath, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { digest, execute, installed, type Binary } from '../toolpacks/engine.js'
import type { Example, Recipe } from '../toolpacks/catalog.js'

export const programs = ['jq', 'python_json'] as const
export type Program = (typeof programs)[number]
export type Action = {
  program: Program
  flags: string[]
  recipe: Recipe
}

const usageArgs = ['-I', '-S', '-B', '-X', 'utf8', '-m', 'json.tool']
function argv(program: Program, options: string[]) {
  return program === 'jq' ? [...options, '.'] : [...usageArgs, ...options]
}

const sample = '{"b":2, "a":"雪"}'
function format(
  program: Program,
  operation: string,
  description: string,
  flag: string,
  expected: string,
): Action {
  return {
    program,
    flags: [flag],
    recipe: {
      operation,
      description,
      input: 'json',
      result: 'json',
      example: { args: argv(program, [flag]), sample, expected },
    },
  }
}
function indent(program: Program): Action {
  const flag = '--indent'
  const example = (width: number): Example => ({
    args: argv(program, [flag, String(width)]),
    sample: '{"x":1}',
    expected: '{\n' + ' '.repeat(width) + '"x": 1\n}',
  })
  return {
    program,
    flags: [flag],
    recipe: {
      operation: 'indent',
      description: 'Pretty-print JSON using two or four spaces.',
      input: 'json',
      result: 'json',
      parameter: 'width',
      variants: { '2': example(2), '4': example(4) },
    },
  }
}

export const actions: readonly Action[] = [
  format('jq', 'compact', 'Compact one JSON value.', '--compact-output', '{"b":2,"a":"雪"}'),
  format(
    'jq',
    'sort_keys',
    'Pretty-print JSON with sorted object keys.',
    '--sort-keys',
    '{\n  "a": "雪",\n  "b": 2\n}',
  ),
  format(
    'jq',
    'ascii',
    'Escape non-ASCII characters as Unicode escapes in JSON.',
    '--ascii-output',
    '{\n  "b": 2,\n  "a": "\\u96ea"\n}',
  ),
  format('jq', 'tab', 'Indent JSON using tabs.', '--tab', '{\n\t"b": 2,\n\t"a": "雪"\n}'),
  indent('jq'),
  {
    program: 'jq',
    flags: ['--raw-input', '--slurp'],
    recipe: {
      operation: 'quote_text',
      description: 'Encode the entire text as a single JSON string.',
      input: 'text',
      result: 'json',
      example: {
        args: argv('jq', ['--raw-input', '--slurp']),
        sample: 'Rain\n雪',
        expected: '"Rain\\n雪"',
      },
    },
  },
  {
    program: 'jq',
    flags: ['--raw-output'],
    recipe: {
      operation: 'unquote_text',
      description: 'Decode a JSON string, preserving any embedded newlines.',
      input: 'json',
      result: 'verbatim',
      example: { args: argv('jq', ['--raw-output']), sample: '"Rain\\n雪"', expected: 'Rain\n雪' },
    },
  },
  format(
    'python_json',
    'compact',
    'Compact one JSON value, escaping non-ASCII characters.',
    '--compact',
    '{"b":2,"a":"\\u96ea"}',
  ),
  format(
    'python_json',
    'sort_keys',
    'Pretty-print JSON with sorted object keys.',
    '--sort-keys',
    '{\n    "a": "\\u96ea",\n    "b": 2\n}',
  ),
  format(
    'python_json',
    'unicode',
    'Format JSON with unescaped Unicode text.',
    '--no-ensure-ascii',
    '{\n    "b": 2,\n    "a": "雪"\n}',
  ),
  format(
    'python_json',
    'tab',
    'Indent JSON using tabs.',
    '--tab',
    '{\n\t"b": 2,\n\t"a": "\\u96ea"\n}',
  ),
  format(
    'python_json',
    'single_line',
    'Format JSON with spaces on one line.',
    '--no-indent',
    '{"b": 2, "a": "\\u96ea"}',
  ),
  indent('python_json'),
]

export async function locate(program: Program): Promise<Binary | undefined> {
  if (program === 'jq') return installed('jq')
  if (process.platform === 'win32' || program !== 'python_json') return
  // Only the isolated standard-library module is supported. No scripts or paths from help text.
  for (const path of [
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3',
    '/usr/bin/python3',
    '/bin/python3',
  ]) {
    let executable: string
    try {
      executable = await realpath(path)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw new Error('Cannot inspect Python interpreter')
    }
    const info = await stat(executable)
    if (!info.isFile() || info.size > 48 * 1024 * 1024) throw new Error('Unsupported interpreter')
    await access(executable, constants.X_OK)
    return { executable, digest: digest(await readFile(executable)) }
  }
}

export function readUsage(program: Program, binary: Binary) {
  const help: Example = {
    args: program === 'jq' ? ['--help'] : [...usageArgs, '--help'],
    sample: '',
    expected: '',
  }
  return execute(
    binary,
    {
      operation: 'usage',
      description: 'Read usage',
      input: 'text',
      result: 'verbatim',
      example: help,
    },
    help,
    '',
  )
}

function decode(text: string) {
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error('Expected one JSON value')
  }
}

export async function convert(binary: Binary, recipe: Recipe, text: string, width?: string) {
  const example = 'example' in recipe ? recipe.example : recipe.variants[width!]!
  const original = recipe.input === 'text' ? text : decode(text)
  if (recipe.operation === 'unquote_text' && typeof original !== 'string')
    throw new Error('Expected one JSON string')
  const output = await execute(binary, recipe, example, text)
  if (recipe.operation === 'unquote_text') {
    if (output !== original + '\n') throw new Error('Decoded text changed')
    return output.slice(0, -1)
  }
  if (!isDeepStrictEqual(original, decode(output))) throw new Error('JSON value changed')
  return output
}

export async function probe(binary: Binary, recipe: Recipe) {
  if ('example' in recipe)
    return (await convert(binary, recipe, recipe.example.sample)) === recipe.example.expected
  for (const [width, example] of Object.entries(recipe.variants)) {
    if ((await convert(binary, recipe, example.sample, width)) !== example.expected) return false
  }
  return true
}
