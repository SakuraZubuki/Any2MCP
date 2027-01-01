import assert from 'node:assert/strict'
import test from 'node:test'
import {
  learnDocumentStatus as learn,
  statusProof,
  verifyDocumentStatus as verify,
} from '../dist/live/desktop-document-status.js'

const rejected = /DESKTOP_DOCUMENT_STATUS/
const feather = (n) => [`Encoding: UTF-8   Lines: ${n}   Sel. Chars: 0   Words:`]
const geany = (n) => [
  'No symbols found',
  `line: 1 / ${n}\t col: 0\t sel: 0\t INS      TAB      MOD      EOL: LF      encoding: UTF-8      filetype: None      scope: unknown`,
]

test('learn the one varying decimal slot in FeatherPad and Geany without storing labels', () => {
  for (const layout of [feather, geany]) {
    const proof = learn(layout(1), layout(2))
    assert.match(proof.pattern, /^[0-9a-f]{64}$/)
    assert.deepEqual(proof, { slot: 1, pattern: proof.pattern })
    verify(proof, layout(1), 'A2m Sample')
    verify(proof, layout(2), 'Book 9\n草稿 é')
    verify(proof, layout(3), 'Sky 🐋\n84 ABC\n尾')
    verify(proof, layout(12), '一行\n'.repeat(11))
    assert.throws(() => verify(proof, layout(11), '一行\n'.repeat(11)), rejected)
    assert.throws(() => verify(proof, layout('03'), 'x\n\n'), rejected)
  }
})

test('require one canonical 1 to 2 change and preserve all other status text', () => {
  for (const [one, two] of [
    [[], []],
    [[''], ['2']],
    [['ready'], ['ready']],
    [['1'], ['1']],
    [['1'], ['3']],
    [['2'], ['1']],
    [['01'], ['02']],
    [['11'], ['12']],
    [['1 1'], ['2 2']],
    [['1 1'], ['2 0']],
    [['1'], ['2 0']],
    [['1 x'], ['2  x']],
    [['A', '1'], ['A2']],
    [
      ['a', 'b', 'c', 'd', '1'],
      ['a', 'b', 'c', 'd', '2'],
    ],
  ])
    assert.throws(() => learn(one, two), rejected)
})

test('bind row boundaries, whitespace, other readings and the exact slot at verification', () => {
  const proof = learn(geany(1), geany(2))
  const [label, text] = geany(3)
  for (const lines of [
    [],
    [label, text.replace('col: 0', 'col: 1')],
    [label, text.replace('\t', ' ')],
    [label + '\n' + text],
    [text, label],
    [label, text, 'extra'],
    feather(3),
  ])
    assert.throws(() => verify(proof, lines, 'one\n\n'), rejected)
  for (const invalid of [
    { ...proof, slot: 0 },
    { ...proof, slot: 4096 },
    { ...proof, pattern: '0'.repeat(64) },
    { ...proof, text: 'extra' },
  ])
    assert.throws(() => verify(invalid, geany(1), 'one'), rejected)
})

test('slot numbering spans all rows, including 0 and 4095, with no label vocabulary', () => {
  const layout = (count, n) => ['9 '.repeat(count) + '行数', '🟢', '草稿', String(n)]
  for (const slot of [0, 4095]) {
    const proof = learn(layout(slot, 1), layout(slot, 2))
    assert.equal(proof.slot, slot)
    assert.ok(statusProof.safeParse(proof).success)
    verify(proof, layout(slot, 10), '\n'.repeat(9))
  }
  assert.throws(() => learn(layout(4096, 1), layout(4096, 2)), rejected)
})
