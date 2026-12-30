import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, readFile, realpath, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { catalog, type Example, type Recipe } from './catalog.js'
import { records, checkWrap } from './text-checks.js'

export const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')
export type Binary = { executable: string; digest: string }

// Exclude the project directory and PATH. Only look for known native programs in installed locations.
const roots = ['/usr/bin', '/bin', '/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin']
export async function installed(pack: string): Promise<Binary | undefined> {
  if (!catalog.some((item) => item.pack === pack)) throw new Error('Unknown pack')
  if (process.platform === 'win32') return
  const locations =
    pack === 'uconv' ? [...roots, '/opt/homebrew/opt/icu4c/bin', '/usr/local/opt/icu4c/bin'] : roots
  for (const root of locations) {
    const path = root + '/' + pack
    let executable: string
    try {
      executable = await realpath(path)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw new Error('Unable to inspect the program')
    }
    const info = await stat(executable)
    if (!info.isFile() || info.size > 48 * 1024 * 1024) throw new Error('Unsupported program file')
    await access(executable, constants.X_OK)
    return { executable, digest: digest(await readFile(executable)) }
  }
}

function invoke(
  binary: Binary,
  args: readonly string[],
  text: string,
  unicode: boolean,
): Promise<string> {
  const locale = unicode ? (process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8') : 'C'
  return new Promise((resolve, reject) => {
    const child = execFile(
      binary.executable,
      args,
      {
        shell: false,
        cwd: '/',
        timeout: 4000,
        killSignal: 'SIGKILL',
        maxBuffer: 128 * 1024,
        encoding: 'buffer',
        env: { PATH: '/usr/bin:/bin', LANG: locale, LC_ALL: locale },
      },
      (err, out) => {
        if (err) return reject(new Error('Program rejected input or exceeded its limits'))
        try {
          resolve(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(out))
        } catch {
          reject(new Error('Expected UTF-8 text'))
        }
      },
    )
    child.stdin?.on('error', () => reject(new Error('Stdin closed early')))
    child.stdin?.end(text, 'utf8')
  })
}

function checkJson(text: string) {
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new Error('Expected one JSON value')
  }
}

function checkInput(recipe: Recipe, text: string) {
  if (text.includes('\0') || Buffer.from(text).toString() !== text)
    throw new Error('Expected valid UTF-8 without NULs')
  if (recipe.input === 'text' || recipe.input === 'records') return
  const value = checkJson(text)
  if (recipe.input === 'json') return
  if (
    value === null ||
    typeof value !== 'object' ||
    (recipe.input === 'array' && !Array.isArray(value)) ||
    (recipe.input === 'object' && Array.isArray(value))
  )
    throw new Error('Unexpected JSON shape')
}

export async function execute(binary: Binary, recipe: Recipe, example: Example, input: string) {
  checkInput(recipe, input)
  const plan = recipe.input === 'records' ? records(recipe, example, input) : undefined
  const unicode =
    recipe.result === 'paragraph' ||
    recipe.result === 'codepoints' ||
    recipe.result === 'wrap' ||
    (recipe.input === 'records' && recipe.operation !== 'numeric')
  const out = await invoke(binary, example.args, plan?.stdin ?? input, unicode)
  let text = out
  switch (recipe.result) {
    case 'records':
      if (text !== plan?.expected)
        throw new Error('The program returned unexpected rows or changed cells')
      break
    case 'wrap':
      checkWrap(plan!.stdin, text, Number(example.args.at(-1)))
      break
    case 'codepoints':
      text = out.trim()
      if (text !== String([...input].length)) throw new Error('Unexpected Unicode length')
      break
    case 'mac':
      if (text.normalize('NFD') !== input.normalize('NFD'))
        throw new Error('Unexpected Unicode composition')
      break
    case 'normalized':
      if (text !== input.normalize(example.args.at(-1))) throw new Error('Unexpected normalization')
      break
    case 'lettercase':
      if (
        text !== (example.args.at(-1) === 'Any-Upper' ? input.toUpperCase() : input.toLowerCase())
      )
        throw new Error('Unexpected Unicode casing')
      break
    case 'transliterated':
      if (!text && input.trim()) throw new Error('Empty transliteration')
      break
    case 'count':
      text = out.trim()
      if (!/^\d+$/.test(text)) throw new Error('Expected a decimal count')
      break
    case 'json':
      text = out.replace(/\n$/, '')
      checkJson(text)
      break
    case 'jsonl':
      text = out.replace(/\n$/, '')
      if (text) text.split('\n').forEach(checkJson)
      break
    case 'paragraph':
      if (input.replace(/\s/g, '') !== text.replace(/\s/g, ''))
        throw new Error('Formatting lost text')
      break
    case 'html':
      if (!/<html[\s>]/i.test(text) || !/<\/html>\s*$/i.test(text))
        throw new Error('Invalid HTML output')
      break
    case 'rtf':
      if (!text.startsWith('{\\rtf') || !text.trimEnd().endsWith('}'))
        throw new Error('Invalid RTF output')
      break
    case 'plist':
      if (!text.startsWith('<?xml') || !text.trimEnd().endsWith('</plist>'))
        throw new Error('Invalid plist output')
  }
  if (text.length > 4096 || text.includes('\0')) throw new Error('Result exceeds text contract')
  return text
}

export async function verify(binary: Binary, recipe: Recipe) {
  const examples = 'example' in recipe ? [recipe.example] : Object.values(recipe.variants)
  for (const example of examples) {
    const actual = await execute(binary, recipe, example, example.sample)
    const variableMarkup = ['html', 'rtf', 'plist'].includes(recipe.result)
    if (variableMarkup ? !actual.includes(example.expected) : actual !== example.expected)
      return false
  }
  return true
}
