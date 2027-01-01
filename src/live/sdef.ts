import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { SaxesParser } from 'saxes'

type Term = { name: string; code: string; description: string }
type Field = Term & { type: string }
type Command = Term & {
  suite: string
  parameters: Array<Field & { direct: boolean; optional: boolean }>
  result?: string
}
type ObjectType = Term & {
  suite: string
  properties: Array<Field & { access: 'r' | 'w' | 'rw' | 'unspecified' }>
}

// SDEF is descriptive metadata only. Neither a command name nor its event
// code establishes that the app currently supports or authorizes execution.
export type SdefDefinition = {
  bundle: string
  version: string
  file: string
  infoDigest: string
  sourceDigest: string
  omittedIncludes: number
  suites: Term[]
  commands: Command[]
  classes: ObjectType[]
}

class Invalid extends Error {}
function check(ok: unknown, why = 'FORMAT'): asserts ok {
  if (!ok) throw new Invalid('SDEF_' + why)
}
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const metaLimit = 1024 * 1024

async function directory(path: string) {
  check((await lstat(path)).isDirectory() && (await realpath(path)) === path, 'PATH')
}

// Do not enumerate the app. Open only its Info.plist and the single declared
// resource. Check both the open file and its directory entry before reading.
async function read(file: string, limit: number) {
  const initial = await lstat(file)
  check(initial.isFile() && initial.nlink === 1 && (await realpath(file)) === file, 'PATH')
  check(initial.size > 0 && initial.size <= limit, 'LIMIT')
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const same = async () => {
      const stat = await fd.stat()
      const entry = await lstat(file)
      check(
        stat.isFile() &&
          stat.nlink === 1 &&
          stat.dev === initial.dev &&
          stat.ino === initial.ino &&
          stat.size === initial.size &&
          stat.ctimeMs === initial.ctimeMs &&
          entry.dev === stat.dev &&
          entry.ino === stat.ino &&
          (await realpath(file)) === file,
        'CHANGED',
      )
    }
    await same()
    const bytes = Buffer.alloc(initial.size + 1)
    check((await fd.read(bytes, 0, bytes.length, 0)).bytesRead === initial.size, 'CHANGED')
    await same()
    return bytes.subarray(0, initial.size)
  } finally {
    await fd.close()
  }
}

// Binary plist conversion only, with a fixed system executable and a bounded
// stdin snapshot. Never give plutil a path, arbitrary XML or a user argument.
async function propertyList(bytes: Buffer) {
  if (!bytes.subarray(0, 8).equals(Buffer.from('bplist00'))) return bytes
  check(process.platform === 'darwin', 'BINARY')
  return new Promise<Buffer>((resolve, reject) => {
    const fail = () => reject(new Invalid('SDEF_BINARY'))
    const child = execFile(
      '/usr/bin/plutil',
      ['-convert', 'xml1', '-o', '-', '--', '-'],
      {
        encoding: 'buffer',
        timeout: 2500,
        maxBuffer: metaLimit,
        cwd: '/',
        env: { PATH: '/usr/bin:/bin' },
      },
      (err, out) => (err || !out.length ? fail() : resolve(out)),
    )
    child.stdin!.on('error', fail)
    child.stdin!.end(bytes)
  })
}

type Node = { tag: string; attrs: Record<string, string>; children: Node[]; text: string }
const dtd = {
  plist:
    /^plist PUBLIC "-\/\/Apple(?: Computer)?\/\/DTD PLIST 1\.0\/\/EN" "http:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd"$/,
  dictionary: /^dictionary SYSTEM "file:\/\/(?:localhost)?\/System\/Library\/DTDs\/sdef\.dtd"$/,
}
function xml(bytes: Buffer, root: 'plist' | 'dictionary') {
  const parser = new SaxesParser({ xmlns: true })
  const stack: Node[] = []
  let top: Node | undefined,
    count = 0,
    omittedIncludes = 0
  const reject = (): never => {
    throw new Invalid('SDEF_XML')
  }
  parser.on('error', reject)
  parser.on('processinginstruction', reject)
  parser.on('xmldecl', (decl) => {
    if (decl.version !== '1.0' || (decl.encoding && !/^utf-8$/i.test(decl.encoding))) reject()
  })
  // These literal legacy Apple headers are identifiers only. Saxes does
  // not resolve DTDs or load resources. Internal subsets are never accepted.
  parser.on('doctype', (name) => {
    if (!dtd[root].test(name.trim())) reject()
  })
  parser.on('cdata', () => {
    if (root !== 'dictionary' || !stack.some((node) => node.tag === 'documentation')) reject()
  })
  parser.on('opentag', (raw) => {
    check(
      ++count <= 16384 && stack.length < 32 && Object.keys(raw.attributes).length <= 32,
      'LIMIT',
    )
    const attrs: Record<string, string> = Object.create(null)
    const parent = stack.at(-1)
    const include =
      raw.local === 'include' && /^http:\/\/www.w3.org\/200[13]\/XInclude$/.test(raw.uri)
    if (raw.uri && !include) reject()
    for (const a of Object.values(raw.attributes)) {
      if (a.uri === 'http://www.w3.org/2000/xmlns/') continue
      if (a.uri || (/^(?:src|href|base)$/i.test(a.local) && !include)) reject()
      check(a.value.length <= 4096, 'LIMIT')
      attrs[a.local] = a.value
    }
    if (raw.local === 'include') {
      // Some system apps import CocoaStandard. Report an omission without
      // reading it or parsing the supplied XPointer as a query.
      check(
        include &&
          root === 'dictionary' &&
          (parent?.tag === 'suite' || parent?.tag === 'dictionary') &&
          /^file:\/\/(?:localhost)?\/System\/Library\/ScriptingDefinitions\/CocoaStandard\.sdef$/.test(
            attrs.href ?? '',
          ) &&
          Object.keys(attrs).every((k) => k === 'href' || k === 'xpointer') &&
          ++omittedIncludes <= 32,
        'INCLUDE',
      )
    }
    if (parent?.tag === 'include') reject()
    const node: Node = { tag: raw.local, attrs, children: [], text: '' }
    if (parent) parent.children.push(node)
    else top = node
    stack.push(node)
  })
  parser.on('text', (text) => {
    const item = stack.at(-1)
    if (!item) return
    if (root === 'plist' && (item.tag === 'key' || item.tag === 'string')) item.text += text
    else if (item.tag === 'include' && text.trim()) reject()
  })
  parser.on('closetag', () => {
    stack.pop()
  })
  parser.write(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).close()
  check(top && top.tag === root && !stack.length, 'XML')
  return { top, omittedIncludes }
}

function dictionaryKeys(root: Node) {
  check(root.tag === 'dict' && root.children.length % 2 === 0, 'INFO')
  const keys = new Map<string, Node>()
  for (let i = 0; i < root.children.length; i += 2) {
    const k = root.children[i]!
    check(k.tag === 'key' && !k.children.length && k.text && !keys.has(k.text), 'INFO')
    keys.set(k.text, root.children[i + 1]!)
  }
  return keys
}
function scalar(node: Node, max = 200) {
  check(
    node.tag === 'string' &&
      !node.children.length &&
      node.text.trim() === node.text &&
      node.text.length <= max &&
      !/[\p{Cc}\p{Cf}]/u.test(node.text),
    'INFO',
  )
  return node.text
}
function value(keys: Map<string, Node>, key: string) {
  const node = keys.get(key)
  if (node) return scalar(node)
}
function array(node: Node | undefined, limit = 512) {
  if (!node) return []
  check(node.tag === 'array' && node.children.length <= limit, 'INFO')
  return node.children
}
function strings(node: Node | undefined) {
  return array(node).map((n) => {
    const v = scalar(n, 160)
    check(v && !/[\\/:]/.test(v), 'INFO')
    return v
  })
}
function identity(keys: Map<string, Node>) {
  const bundle = value(keys, 'CFBundleIdentifier')
  const version = value(keys, 'CFBundleShortVersionString') || value(keys, 'CFBundleVersion')
  check(
    bundle && /^[A-Za-z0-9][A-Za-z0-9.-]{0,199}$/.test(bundle) && version && version.length <= 120,
    'INFO',
  )
  return { bundle, version }
}
function declaration(keys: Map<string, Node>) {
  const file = value(keys, 'OSAScriptingDefinition')
  if (file === undefined) return
  check(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,155}\.sdef$/.test(file) && !file.includes('..'), 'PATH')
  return file
}
function text(value: string | undefined, max = 160) {
  const result = (value ?? '').replace(/\s+/gu, ' ').trim()
  check(result.length > 0 && result.length <= max && !/[\p{Cc}\p{Cf}]/u.test(result))
  return result
}
function term(n: Node): Term {
  const a = n.attrs
  const extension = n.tag === 'class-extension',
    direct = n.tag === 'direct-parameter'
  const code = extension || direct ? '' : a.code
  // Spaces in four- and eight-character codes are significant.
  check(
    code !== undefined &&
      (extension ||
        direct ||
        (/^[ -~]+$/.test(code) && code.length === (n.tag === 'command' ? 8 : 4))),
  )
  return {
    code,
    name: direct ? 'direct parameter' : text(extension ? a.extends : a.name),
    description: a.description?.trim() ? text(a.description, 1024) : '',
  }
}
function yes(value: string | undefined) {
  check(value === undefined || value === 'yes' || value === 'no')
  return value === 'yes'
}
function entries(n: Node, ...kinds: string[]) {
  return n.children.filter((child) => kinds.includes(child.tag) && !yes(child.attrs.hidden))
}
function type(n: Node): string {
  const choices = entries(n, 'type')
  check(!n.attrs.type || !choices.length)
  const forms = choices.length ? choices : [n]
  check(forms.length <= 32, 'LIMIT')
  return text(
    forms.map((f) => (yes(f.attrs.list) ? 'list of ' : '') + text(f.attrs.type)).join(' | '),
    1024,
  )
}
function unique(items: Term[]) {
  check(new Set(items.map((t) => t.name.normalize('NFC'))).size === items.length, 'AMBIGUOUS')
}
function dictionary(bytes: Buffer) {
  const { top, omittedIncludes } = xml(bytes, 'dictionary')
  const suites: Term[] = [],
    commands: Command[] = [],
    classes: ObjectType[] = []
  for (const suite of entries(top, 'suite')) {
    const s = term(suite)
    suites.push(s)
    const localCommands = entries(suite, 'command').map((n) => {
      const parameters = entries(n, 'direct-parameter', 'parameter').map((p) => ({
        ...term(p),
        direct: p.tag === 'direct-parameter',
        optional: yes(p.attrs.optional),
        type: type(p),
      }))
      unique(parameters)
      const results = entries(n, 'result')
      check(results.length <= 1 && parameters.length <= 64, 'LIMIT')
      return {
        ...term(n),
        suite: s.name,
        parameters,
        ...(results[0] ? { result: type(results[0]) } : {}),
      }
    })
    unique(localCommands)
    commands.push(...localCommands)
    for (const c of entries(suite, 'class', 'class-extension')) {
      const properties = entries(c, 'property').map<ObjectType['properties'][number]>((p) => {
        const access = p.attrs.access
        check(access === undefined || access === 'r' || access === 'w' || access === 'rw')
        return { ...term(p), type: type(p), access: access ?? 'unspecified' }
      })
      unique(properties)
      check(properties.length <= 512, 'LIMIT')
      classes.push({ ...term(c), suite: s.name, properties })
    }
  }
  check(suites.length <= 128 && commands.length <= 1024 && classes.length <= 1024, 'LIMIT')
  unique(suites)
  return { omittedIncludes, suites, commands, classes }
}

async function metadata(file: string) {
  const app = resolve(file)
  check(app.endsWith('.app'), 'PATH')
  // macOS temporary paths may start with the system /var or /tmp alias.
  const root = await realpath(app)
  check(
    root === app ||
      (process.platform === 'darwin' && /^\/(?:tmp|var)\//.test(app) && root === '/private' + app),
    'PATH',
  )
  await directory(root)
  const contents = join(root, 'Contents')
  await directory(contents)
  const info = await read(join(contents, 'Info.plist'), metaLimit)
  const { top } = xml(await propertyList(info), 'plist')
  check(top.children.length === 1, 'INFO')
  const keys = dictionaryKeys(top.children[0]!)
  return { contents, keys, infoDigest: hash(info) }
}

export type BundleDefinition = {
  bundle: string
  version: string
  executable: string
  infoDigest: string
  documents: Array<{ role: string; extensions: string[]; types: string[] }>
  services: string[]
  scripting: boolean
}

// Inspect declarations only. The executable is a name, never opened. Preserve
// repeated registrations and role "None", which does not grant editing.
export async function inspectBundle(file: string): Promise<BundleDefinition> {
  try {
    const { keys, infoDigest } = await metadata(file)
    const executable = value(keys, 'CFBundleExecutable')
    check(
      executable && executable !== '.' && executable !== '..' && !/[\\/:]/.test(executable),
      'INFO',
    )
    const documents = array(keys.get('CFBundleDocumentTypes'), 2048).map((record) => {
      const entry = dictionaryKeys(record)
      const role = value(entry, 'CFBundleTypeRole') ?? 'unspecified'
      check(role.length > 0 && role.length <= 64, 'INFO')
      return {
        role,
        extensions: strings(entry.get('CFBundleTypeExtensions')),
        types: strings(entry.get('LSItemContentTypes')),
      }
    })
    const services = array(keys.get('NSServices')).flatMap((record) => {
      const method = value(dictionaryKeys(record), 'NSMessage')
      if (method === undefined) return []
      check(method.length > 0 && !/[\\/]/.test(method), 'INFO')
      return [method]
    })
    return {
      ...identity(keys),
      executable,
      infoDigest,
      documents,
      services,
      scripting: keys.has('OSAScriptingDefinition'),
    }
  } catch (error) {
    if (error instanceof Invalid) throw error
    throw new Invalid('SDEF_INVALID')
  }
}

// URL registrations are hints for an adapter author, never permission to
// launch a URL or evidence that a business operation exists.
export async function inspectRegistration(file: string) {
  const { keys, infoDigest } = await metadata(file)
  const schemes = array(keys.get('CFBundleURLTypes')).flatMap((record) =>
    strings(dictionaryKeys(record).get('CFBundleURLSchemes')).filter(
      (s) => /^[a-z][a-z0-9+.\-]{0,62}$/i.test(s) && !/auth|login|callback/i.test(s),
    ),
  )
  return {
    ...identity(keys),
    infoDigest,
    scripting: keys.has('OSAScriptingDefinition'),
    schemes: [...new Set(schemes)],
  }
}

export async function inspectSdef(file: string): Promise<SdefDefinition | undefined> {
  try {
    const { keys, contents, infoDigest } = await metadata(file)
    const name = declaration(keys)
    if (!name) return
    const app = identity(keys)
    const resources = join(contents, 'Resources')
    await directory(resources)
    const source = await read(join(resources, name), 512 * 1024)
    return { ...app, file: name, infoDigest, sourceDigest: hash(source), ...dictionary(source) }
  } catch (error) {
    if (error instanceof Invalid) throw error
    throw new Invalid('SDEF_INVALID')
  }
}
