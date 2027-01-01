import { strict as assert } from 'node:assert'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const root = fileURLToPath(new URL('../', import.meta.url))
const directory = join(root, 'docs')
const files = readdirSync(directory, { recursive: true })
  .filter((name) => name.endsWith('.md') && name !== 'README.md')
  .sort()
const index = join(directory, 'README.md')
const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts
const linked = []
const commands = new Set()
const examples = new Set()
const samples = []
const shellSources = new Map()
const outputPaths = new Map()
let shellExamples = 0
let checked = 0

function localFile(path, context) {
  const local = relative(root, path)
  assert.ok(
    local !== '..' && !local.startsWith('..' + sep) && existsSync(path),
    context + ' references a missing local target ' + local,
  )
}

for (const file of [
  join(root, 'README.md'),
  join(root, 'README.en.md'),
  index,
  ...files.map((name) => join(directory, name)),
]) {
  const raw = readFileSync(file, 'utf8')
  const context = relative(root, file)
  // A complete JSON example should be usable as written. Flag copies for
  // review even if formatting differs, but allow intentional standalone examples.
  for (const [, code] of raw.matchAll(/^```json[ \t]*\n([\s\S]*?)^```[ \t]*$/gm)) {
    let sample
    try {
      sample = JSON.parse(code)
    } catch (error) {
      throw new Error(context + ' contains an invalid JSON example', { cause: error })
    }
    const copy = samples.find((s) => s.context !== context && isDeepStrictEqual(s.sample, sample))
    if (copy) console.warn('Repeated JSON example in ' + copy.context + ' and ' + context)
    samples.push({ sample, context })
  }
  // Different commands can still compete for a directory that must be new.
  // Check literal paths in both snippets and inline recipes. A fetch --verify
  // invocation consumes previously acquired samples instead of creating them.
  for (const line of raw.replace(/[ \t]*\\\n[ \t]*/g, ' ').split('\n')) {
    if (/node examples\/[\w-]+\/fetch\.mjs .*--verify\b/.test(line)) continue
    for (const [, path] of line.matchAll(/--out\s+["']?(\.any2mcp\/[\w./-]+)(?=[\s"'`]|$)/g)) {
      const previous = outputPaths.get(path)
      assert.ok(
        !previous || previous === context,
        path + ' output reused in ' + previous + ' and ' + context,
      )
      outputPaths.set(path, context)
    }
  }
  // Syntax only. Do not run example commands or source shell startup files.
  if (process.platform !== 'win32') {
    for (const [, code] of raw.matchAll(/^```sh[ \t]*\n([\s\S]*?)^```[ \t]*$/gm)) {
      const result = spawnSync('/bin/sh', ['-n'], { input: code, env: {}, encoding: 'utf8' })
      assert.equal(result.status, 0, context + ' invalid sh example\n' + result.stderr)
      // Report copies for review. A self-contained recipe may need one.
      const key = code.trim()
      const first = shellSources.get(key)
      if (first && first !== context)
        console.warn('Repeated shell example in ' + first + ' and ' + context)
      else shellSources.set(key, context)
      shellExamples++
    }
  }
  const text = raw.replace(/^```[^\n]*\n[\s\S]*?^```[ \t]*$/gm, '')
  assert.doesNotMatch(text, /^```/m, context + ' contains an unmatched code fence')
  for (const [, name] of raw.matchAll(/\bnpm run ([a-zA-Z0-9:_-]+)/g)) {
    assert.ok(Object.hasOwn(scripts, name), context + ' references unknown command npm run ' + name)
    commands.add(name)
  }
  for (const [, name] of raw.matchAll(/\bnode ((?:examples|scripts)\/[\w./-]+\.mjs)\b/g)) {
    localFile(resolve(root, name), context)
    examples.add(name)
  }
  for (const [, target] of text.matchAll(/\]\(([^)\n]+)\)/g)) {
    if (/^(?:https?:|mailto:)/i.test(target)) continue
    const [name, fragment] = target.split('#')
    // pack-local copies this guide alone as the installed README.
    if (file === join(directory, 'installation.md'))
      assert.equal(name, '', context + ' links outside the installed README: ' + target)
    const path = name ? resolve(dirname(file), decodeURIComponent(name)) : file
    localFile(path, context)
    if (fragment && path.endsWith('.md')) {
      const headings = [...readFileSync(path, 'utf8').matchAll(/^#{1,6} (.+)$/gm)].map(
        ([, heading]) =>
          heading
            .trim()
            .toLowerCase()
            .replace(/[^\p{L}\p{N}_ -]/gu, '')
            .replaceAll(' ', '-'),
      )
      assert.ok(
        headings.includes(decodeURIComponent(fragment)),
        context + ' references a missing heading ' + target,
      )
    }
    if (file === index && path.endsWith('.md')) linked.push(relative(directory, path))
    checked++
  }
}
// A child directory created first also blocks creating a fresh parent later.
for (const [path, context] of outputPaths) {
  const parts = path.split('/')
  while (parts.length > 2) {
    parts.pop()
    const parent = parts.join('/')
    assert.ok(
      !outputPaths.has(parent),
      path + ' in ' + context + ' is inside output ' + parent + ' in ' + outputPaths.get(parent),
    )
  }
}
assert.deepEqual(linked.sort(), files, 'List each guide in docs/README.md once')
console.log(
  checked +
    ' local links, ' +
    outputPaths.size +
    ' output paths, ' +
    samples.length +
    ' JSON examples, ' +
    shellExamples +
    ' shell snippets, ' +
    commands.size +
    ' npm commands and ' +
    examples.size +
    ' script paths checked across ' +
    files.length +
    ' guides and three READMEs.',
)
