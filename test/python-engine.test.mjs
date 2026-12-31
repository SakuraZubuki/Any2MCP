import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { inspectPython, callPython } from '../dist/python/engine.js'

const calendar = await inspectPython('stdlib:calendar').catch((e) => {
  if (e.message === 'PYTHON_UNAVAILABLE' && process.env.ANY2MCP_PYTHON_TEST !== '1') return null
  throw e
})
const native = { skip: !calendar && 'requires a trusted installed Python 3 interpreter' }
const sha = (v) => createHash('sha256').update(v).digest('hex')
const scalar = (type, value) => ({ kind: 'scalar', fields: [{ key: 'value', type, value }] })
async function fixture(t, code) {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-python-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'sample.py')
  await writeFile(file, code, { mode: 0o600 })
  return { dir, file }
}
test('reject invalid sources and local paths before running Python', async (t) => {
  const { dir, file } = await fixture(t, 'def ok(x: int): return x\n')
  const link = join(dir, 'link.py')
  await symlink(file, link)
  for (const path of [link, dir, join(dir, 'missing.py'), 'stdlib:other', 'stdlib:math.py'])
    await assert.rejects(inspectPython(path), { message: 'PYTHON_SOURCE' })
  for (const bad of [Buffer.alloc(65537, 32), Buffer.from([0xff, 0x00]), '']) {
    await writeFile(file, bad)
    await assert.rejects(inspectPython(file), { message: 'PYTHON_SOURCE' })
  }
})

test(
  'static preview never evaluates decorators, defaults, return annotations or function bodies',
  native,
  async (t) => {
    const code = `"""Demo"""
@undefined_decoration
def decorated(x: int): return x
def default(x: int=1/0): return x
def public(x: int, /, y: str) -> undefined_type:
    return f"{x:03d}-{y.upper()}"
def _private(x: int): return x
def optional(*, x: int): return x
def missing(x): return x
def untyped(x: list): return x
def many(a: int,b: int,c: int,d: int): return a
def variable(*args: int): return args
def named(**kwargs: int): return kwargs
async def later(x: int): return x
def side_effect(x: int): print(x)
def dependency(x: int): return another(x)
def reject(x: str): raise RuntimeError("do not forward")
`
    const { dir, file } = await fixture(t, code)
    const source = await inspectPython(file)
    assert.equal(source.file, file)
    assert.equal(source.sourceDigest, sha(code))
    assert.match(source.bridgeDigest, /^[0-9a-f]{64}$/)
    assert.match(source.programDigest, /^[0-9a-f]{64}$/)
    assert.match(source.version, /^3\.\d+\.\d+$/)
    assert.deepEqual(
      source.methods.map((m) => m.name),
      ['public', 'reject'],
    )
    assert.deepEqual(source.methods[0], {
      name: 'public',
      parameters: [
        { name: 'x', type: 'int' },
        { name: 'y', type: 'str' },
      ],
      line: 5,
    })
    assert.deepEqual(await inspectPython(file), source)
    assert.deepEqual(await callPython(source, 'public', ['7', 'blue']), scalar('str', '007-BLUE'))
    await assert.rejects(callPython(source, 'reject', ['private value']), {
      message: 'PYTHON_EXECUTION',
    })
    for (const name of [
      '_private',
      'decorated',
      'reject(x)',
      'missing',
      'side_effect',
      'later',
      'public.extra',
    ])
      await assert.rejects(callPython(source, name, ['1']), { message: 'PYTHON_CANDIDATE' })
    assert.deepEqual(await readdir(dir), ['sample.py'])
  },
)
test(
  'top level execution, imports, ambiguous definitions and syntax errors fail closed',
  native,
  async (t) => {
    const { file } = await fixture(t, 'x')
    const valid = 'def calculate(x: int): return x+1\n'
    for (const code of [
      'raise RuntimeError("no execution")\n' + valid,
      'import math\n' + valid,
      'x = 4\n' + valid,
      valid + valid,
      'def malformed(:\n',
      Array.from({ length: 65 }, (_, i) => valid.replace('calculate', 'c' + i)).join(''),
    ]) {
      await writeFile(file, code)
      await assert.rejects(inspectPython(file), { message: 'PYTHON_SOURCE' })
    }
  },
)
test(
  'strict positional domains, data stays data and record and tuple fields retain exact Python types',
  native,
  async (t) => {
    const { file } = await fixture(
      t,
      `def echo(text: str): return text
def pair(number: int, qty: float, active: bool, /):
    return number, qty, active
def label(name: str, count: int):
    return {"name": name.strip().upper(), "lots": count//10, "odd": count%2==1}
`,
    )
    const src = await inspectPython(file)
    for (const s of ['2 + 3', 'name.strip()', '{"key":"value"}\n中文', '🤝'.repeat(2048)])
      assert.deepEqual(await callPython(src, 'echo', [s]), scalar('str', s))
    for (const bad of ['', null, false, 3, 'x\0', 'x'.repeat(4097), '🤝'.repeat(2049), '\ud800'])
      assert.equal(await callPython(src, 'echo', [bad]), null)
    for (const bad of ['+1', '-0', '03', '1.5', '1000000', '1e3'])
      assert.equal(await callPython(src, 'pair', [bad, '1', 'true']), null)
    for (const bad of ['-0.0', '-0', '3.', '01.5', '+1.2', '1e3', '0.0000001', 'inf', 'nan'])
      assert.equal(await callPython(src, 'pair', ['1', bad, 'false']), null)
    for (const bad of ['1', 'TRUE', ' yes '])
      assert.equal(await callPython(src, 'pair', ['1', '1', bad]), null)
    assert.equal(await callPython(src, 'pair', []), null)
    assert.deepEqual(await callPython(src, 'pair', ['-999999', '0.125', 'false']), {
      kind: 'tuple',
      fields: [
        { key: '0', type: 'int', value: '-999999' },
        { key: '1', type: 'float', value: '0.125' },
        { key: '2', type: 'bool', value: 'false' },
      ],
    })
    assert.deepEqual(await callPython(src, 'label', [' teal ', '35']), {
      kind: 'record',
      fields: [
        { key: 'name', type: 'str', value: 'TEAL' },
        { key: 'lots', type: 'int', value: '3' },
        { key: 'odd', type: 'bool', value: 'true' },
      ],
    })
  },
)
test(
  'domain errors return null, but malformed or oversized results and runner failures throw',
  native,
  async (t) => {
    const { file } = await fixture(
      t,
      `def invalid(x: str): raise ValueError(x)
def mismatch(x: str): return 1+x
def missing(x: str): return x[100]
def zero(x: str): return 3/0
def crash(x: str): raise RuntimeError(x)
def empty(x: str): return ""
def nonfinite(x: str): return float("inf")
def huge(x: str): return 9007199254740992
def expand(x: str): return x*4097
def nested(x: str): return {"p": (x,x)}
def reserved(x: str): return {"constructor": x}
def too_many(x: str): return (1,2,3,4,5,6,7,8,9)
`,
    )
    const src = await inspectPython(file)
    for (const name of ['invalid', 'mismatch', 'missing', 'zero'])
      assert.equal(await callPython(src, name, ['sample']), null)
    for (const name of [
      'crash',
      'empty',
      'nonfinite',
      'huge',
      'expand',
      'nested',
      'reserved',
      'too_many',
    ])
      await assert.rejects(callPython(src, name, ['sample']), { message: 'PYTHON_EXECUTION' })
  },
)
test(
  'the worker and host reject stale program, bridge, method and source snapshots',
  native,
  async (t) => {
    const { file } = await fixture(t, 'def price(amount: int): return amount*2\n')
    const src = await inspectPython(file)
    for (const key of ['sourceDigest', 'bridgeDigest', 'programDigest', 'version']) {
      const wrong = key === 'version' ? '3.0.0' : sha('changed')
      await assert.rejects(callPython({ ...src, [key]: wrong }, 'price', ['5']), {
        message: 'PYTHON_CHANGED',
      })
    }
    const fake = structuredClone(src)
    fake.methods[0].line++
    await assert.rejects(callPython(fake, 'price', ['5']), { message: 'PYTHON_CHANGED' })
    await writeFile(file, 'def price(amount: int): return amount*3\n')
    await assert.rejects(callPython(src, 'price', ['5']), { message: 'PYTHON_CHANGED' })
    assert.deepEqual(
      await callPython(await inspectPython(file), 'price', ['5']),
      scalar('int', '15'),
    )
  },
)
test(
  'fixed stdlib subsets have real signatures and faithfully encode scalars, tuples and calendar weekday enums',
  native,
  async () => {
    const math = await inspectPython('stdlib:math')
    const chars = await inspectPython('stdlib:unicodedata')
    const colors = await inspectPython('stdlib:colorsys')
    for (const source of [calendar, math, chars, colors]) {
      assert.ok(source.methods.length > 0 && source.methods.every((m) => m.line === 0))
      assert.match(source.sourceDigest, /^[0-9a-f]{64}$/)
      assert.equal(source.programDigest, calendar.programDigest)
    }
    assert.deepEqual(
      calendar.methods.map((m) => m.name),
      ['isleap', 'weekday', 'monthrange'],
    )
    assert.deepEqual(await callPython(calendar, 'isleap', ['2024']), scalar('bool', 'true'))
    assert.deepEqual(await callPython(calendar, 'weekday', ['2024', '2', '1']), scalar('int', '3'))
    assert.deepEqual(await callPython(calendar, 'monthrange', ['2024', '2']), {
      kind: 'tuple',
      fields: [
        { key: '0', type: 'int', value: '3' },
        { key: '1', type: 'int', value: '29' },
      ],
    })
    assert.equal(await callPython(calendar, 'monthrange', ['2000', '13']), null)
    assert.deepEqual(await callPython(math, 'floor', ['-3.235']), scalar('int', '-4'))
    assert.deepEqual(await callPython(math, 'sqrt', ['9']), scalar('float', '3.0'))
    assert.equal(await callPython(math, 'sqrt', ['-1']), null)
    await assert.rejects(callPython(math, 'hypot', ['1', '2']), { message: 'PYTHON_CANDIDATE' })
    assert.deepEqual(await callPython(chars, 'category', ['中']), scalar('str', 'Lo'))
    assert.equal(await callPython(chars, 'category', ['ab']), null)
    assert.deepEqual(await callPython(chars, 'normalize', ['NFC', 'e\u0301']), scalar('str', 'é'))
    assert.deepEqual(
      (await callPython(colors, 'rgb_to_hsv', ['1', '0', '0'])).fields.map((f) => f.value),
      ['0.0', '1.0', '1.0'],
    )
  },
)
