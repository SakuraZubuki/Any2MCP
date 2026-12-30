import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, realpath, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'

// Only these literal, reviewed operations ever enter -c. A proof pair is
// checked in a separate editor process before each candidate is considered.
const recipes = {
  sort_ascending: ['%sort', 'b\na\nb', 'a\nb\nb'],
  sort_descending: ['%sort!', 'a\nb\na', 'b\na\na'],
  sort_unique: ['%sort u', 'b\na\nb', 'a\nb'],
  sort_unique_descending: ['%sort! u', 'a\nb\na', 'b\na'],
  sort_ignore_case: ['%sort i', 'B\na\nc', 'a\nB\nc'],
  sort_numeric: ['%sort n', '12\n3\n7', '3\n7\n12'],
  deduplicate_adjacent: ['%uniq', 'a\na\nb\na', 'a\nb\na'],
  reverse_lines: ['g/^/m0', 'b\na\nc', 'c\na\nb'],
  indent_two: ['%>', 'a\n b', '  a\n   b'],
  unindent_two: ['%<', '  a\n   b', 'a\n b'],
  trim_left: [String.raw`%s/^\s\+//e`, '   a\n\tb', 'a\nb'],
  trim_right: [String.raw`%s/\s\+$//e`, 'a \nb\t', 'a\nb'],
  uppercase: ['normal! gggUG', 'Red\nBlue', 'RED\nBLUE'],
  lowercase: ['normal! ggguG', 'Red\nBlue', 'red\nblue'],
  swap_case: ['normal! ggg~G', 'Red\nBlue', 'rED\nbLUE'],
} as const
export type Command = keyof typeof recipes
export const commands = Object.keys(recipes) as [Command, ...Command[]]
const args = [
  '-N',
  '-u',
  'NONE',
  '-U',
  'NONE',
  '--noplugin',
  '-i',
  'NONE',
  '-n',
  '-X',
  '-Z',
  '-m',
  '-es',
  '--cmd',
  'set nomodeline modelines=0 noexrc noswapfile nobackup nowritebackup noundofile viminfo= history=0 encoding=utf-8 eventignore=all clipboard= nohlsearch nomore expandtab shiftwidth=2 tabstop=8 noshiftround runtimepath= packpath= buftype=nofile',
]
// Separate anonymous data pipe. In silent Ex mode, stdin is a possible command
// stream, so fd 0 is always closed to user data, including on error paths.
const load =
  "let lines=json_decode(readfile('/dev/fd/3','b')[0]) | if setline(1,lines) || getline(1,'$') !=# lines | cquit 10 | endif"
const safeguards = {
  '&write': 0,
  '&loadplugins': 0,
  '&modeline': 0,
  '&modelines': 0,
  '&swapfile': 0,
  '&undofile': 0,
  '&backup': 0,
  '&writebackup': 0,
  '&clipboard': '',
  '&history': 0,
  '&viminfofile': 'NONE',
  '&viminfo': '',
  '&runtimepath': '',
  '&packpath': '',
  '&eventignore': 'all',
  '&buftype': 'nofile',
  '&encoding': 'utf-8',
}
// Emit only ASCII numbers, avoiding terminal rendering of tabs, zero-width
// characters and Unicode combining marks by :print.
const save =
  'call setline(1,json_encode([[' +
  Object.keys(safeguards).join(',') +
  "],map(getline(1,'$'), {_, val -> str2list(val, 1)})])) | 1print"
const digest = (v: string | Buffer) => createHash('sha256').update(v).digest('hex')
export const bridgeDigest = digest(JSON.stringify({ recipes, args, load, save, safeguards }))
const binary = '/usr/bin/vim'
async function identity() {
  const path = await realpath(binary)
  const info = await stat(path)
  if (
    !/^\/usr\/bin\/vim(?:\.[a-z0-9]+)?$/.test(path) ||
    !info.isFile() ||
    info.uid !== 0 ||
    (info.mode & 0o022) !== 0 ||
    info.size > 32 * 1024 * 1024
  )
    throw new Error('VIM_UNAVAILABLE')
  return digest(await readFile(path))
}

async function invoke(dir: string, flags: string[], payload: string) {
  const locale = process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8'
  return new Promise<string>((resolve, reject) => {
    const child = spawn(binary, [...args, ...flags], {
      cwd: dir,
      shell: false,
      timeout: 3000,
      killSignal: 'SIGKILL',
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
      env: {
        HOME: dir,
        TMPDIR: dir + '/',
        PATH: '/usr/bin:/bin',
        LANG: locale,
        LC_ALL: locale,
        TERM: 'dumb',
      },
    })
    const chunks: Buffer[] = []
    let size = 0,
      failed = false
    child.stdout!.on('data', (part: Buffer) => {
      size += part.length
      if (size <= 128 * 1024) chunks.push(part)
      else failed = true
    })
    child.stderr!.on('data', () => {
      failed = true
    })
    child.on('error', () => reject(new Error('VIM_UNAVAILABLE')))
    child.on('close', (code) => {
      if (failed || code !== 0) return reject(new Error('VIM_EXECUTION'))
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    const input = child.stdio[3]
    if (!input || !('end' in input)) return reject(new Error('VIM_PIPE'))
    input.on('error', () => {
      failed = true
    })
    input.end(payload, 'utf8')
  })
}

const rows = z
  .array(z.array(z.int().min(1).max(0x10ffff)).max(4096))
  .min(1)
  .max(4096)
function unpack(raw: string, terminated: boolean) {
  const decoded: unknown = JSON.parse(raw)
  if (
    !Array.isArray(decoded) ||
    decoded.length !== 2 ||
    JSON.stringify(decoded[0]) !== JSON.stringify(Object.values(safeguards))
  )
    throw new Error('VIM_ISOLATION')
  const data = rows.safeParse(decoded[1])
  if (!data.success) throw new Error('VIM_OUTPUT')
  const value =
    data.data.map((line) => String.fromCodePoint(...line)).join('\n') + (terminated ? '\n' : '')
  if (value.length > 4096 || Buffer.from(value).toString() !== value) throw new Error('VIM_OUTPUT')
  return value
}
async function edit(dir: string, command: Command, text: string) {
  const terminated = text.endsWith('\n')
  const payload = JSON.stringify((terminated ? text.slice(0, -1) : text).split('\n'))
  const raw = await invoke(
    dir,
    ['-c', load, '-c', recipes[command][0], '-c', save, '-c', 'qa!'],
    payload,
  )
  return unpack(raw, terminated)
}

export type Environment = {
  programDigest: string
  version: string
  available: boolean[]
  apply: (command: Command, text: string) => Promise<string>
}

export async function withVim<T>(
  work: (app: Environment) => Promise<T>,
  pin?: Pick<Environment, 'programDigest' | 'version' | 'available'>,
) {
  const programDigest = await identity().catch(() => {
    throw new Error('VIM_UNAVAILABLE')
  })
  if (pin && pin.programDigest !== programDigest) throw new Error('VIM_CHANGED')
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-vim-'))
  try {
    const query =
      "call setline(1,printf('%d.%d.%d',v:version/100,v:version%100,v:versionlong%10000)) | 1print"
    const version = (await invoke(dir, ['-c', query, '-c', 'qa!'], '')).trim()
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('VIM_UNAVAILABLE')
    if (pin && pin.version !== version) throw new Error('VIM_CHANGED')
    const available: boolean[] = []
    for (const command of commands) {
      const [, sample, expected] = recipes[command]
      const observed = await edit(dir, command, sample).catch(() => null)
      available.push(observed === expected)
    }
    if (!available.some(Boolean)) throw new Error('VIM_UNAVAILABLE')
    if (pin && available.some((v, i) => pin.available[i] !== v)) throw new Error('VIM_CHANGED')
    const answer = await work({
      programDigest,
      version,
      available,
      apply: async (command, text) => {
        if (!available[commands.indexOf(command)]) throw new Error('VIM_UNKNOWN_ACTION')
        return edit(dir, command, text)
      },
    })
    if ((await readdir(dir)).length) throw new Error('VIM_ISOLATION')
    if ((await identity()) !== programDigest) throw new Error('VIM_CHANGED')
    return answer
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
}
