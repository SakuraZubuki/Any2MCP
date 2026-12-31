import { strict as assert } from 'node:assert'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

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
  index,
  ...files.map((name) => join(directory, name)),
]) {
  const raw = readFileSync(file, 'utf8')
  const context = relative(root, file)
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
assert.deepEqual(linked.sort(), files, 'List each guide in docs/README.md once')
console.log(
  checked +
    ' local links, ' +
    commands.size +
    ' npm commands and ' +
    examples.size +
    ' script paths checked across ' +
    files.length +
    ' guides and two READMEs.',
)
