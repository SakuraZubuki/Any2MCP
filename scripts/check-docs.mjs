import { strict as assert } from 'node:assert'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const directory = join(root, 'docs')
const files = readdirSync(directory)
  .filter((name) => name.endsWith('.md') && name !== 'README.md')
  .sort()
const index = join(directory, 'README.md')
const linked = []
let checked = 0
for (const file of [
  join(root, 'README.md'),
  index,
  ...files.map((name) => join(directory, name)),
]) {
  const text = readFileSync(file, 'utf8').replace(/^```[^\n]*\n[\s\S]*?^```[ \t]*$/gm, '')
  for (const [, target] of text.matchAll(/\]\(([^)\n]+)\)/g)) {
    if (/^(?:https?:|mailto:|#)/i.test(target)) continue
    const path = resolve(dirname(file), decodeURIComponent(target.split('#')[0]))
    const local = relative(root, path)
    assert.ok(
      local !== '..' && !local.startsWith('..' + sep) && existsSync(path),
      relative(root, file) + ' references a missing local target ' + target,
    )
    if (file === index && path.endsWith('.md')) linked.push(relative(directory, path))
    checked++
  }
}
assert.deepEqual(linked.sort(), files, 'List each guide in docs/README.md once')
console.log(
  checked +
    ' local documentation links checked across ' +
    files.length +
    ' indexed guides and two READMEs.',
)
