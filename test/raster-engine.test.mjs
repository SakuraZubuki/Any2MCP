import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inspectReader, readers, readImage } from '../dist/raster/engine.js'
import { ocrLine } from '../dist/raster/engine-output.js'
import { probePng } from '../dist/raster/engine-probe.js'
import { validatePNG } from '../dist/raster/collection.js'
import { fixtures } from '../examples/raster/fixtures.mjs'

test('only the four fixed readers and strictly validated PNG snapshots are accepted', async () => {
  assert.deepEqual(readers, ['magick', 'exiftool', 'sips', 'tesseract'])
  assert.ok(Object.isFrozen(readers))
  const image = probePng()
  assert.deepEqual(validatePNG(image), { width: 240, height: 108 })
  for (const reader of ['/usr/bin/sips', 'magick identify', 'unknown', null, 'constructor']) {
    await assert.rejects(inspectReader(reader), { message: 'RASTER_READER_UNAVAILABLE' })
    await assert.rejects(readImage({ reader }, image), { message: 'RASTER_READER_CHANGED' })
  }
  const bad = Buffer.from(image)
  bad[40] ^= 1
  for (const input of [
    null,
    'label.png',
    Buffer.alloc(0),
    Buffer.alloc(4 * 1024 * 1024 + 1),
    image.subarray(0, -1),
    bad,
  ])
    await assert.rejects(readImage({ reader: 'magick' }, input), { message: 'RASTER_IMAGE' })
})

test('one OCR record only, no empty, oversized, multiline, control or invisible formatting output', () => {
  for (const valid of ['3817', 'BOX 19', 'a'.repeat(256)]) {
    assert.equal(ocrLine(valid), valid)
    assert.equal(ocrLine(valid + '\n'), valid)
    assert.equal(ocrLine(valid + '\r\n'), valid)
  }
  for (const invalid of [
    '',
    ' \n',
    'a'.repeat(257),
    'A\nB\n',
    'A\n\n',
    '\nA',
    'A\r',
    'A\t',
    '\x00A',
    '\uFEFFB',
    'A\u2028B',
    'A\u2029B',
    'A\u200BB',
  ])
    assert.throws(() => ocrLine(invalid), { message: 'RASTER_OCR_OUTPUT' })
})

const real = {
  skip:
    process.env.ANY2MCP_RASTER_TEST === '1'
      ? false
      : 'set ANY2MCP_RASTER_TEST=1 with local readers installed',
}
for (const reader of readers)
  test(
    'installed ' +
      reader +
      ' reproduces its probe and reads independent labels with pinned evidence',
    real,
    async (t) => {
      if (reader === 'sips' && process.platform !== 'darwin') return t.skip('macOS only')
      const root = await mkdtemp(join(tmpdir(), 'any2mcp-reader-test-'))
      t.after(() => rm(root, { recursive: true, force: true }))
      const labels = await fixtures(root)
      const engine = await inspectReader(reader)
      assert.deepEqual(Object.keys(engine).sort(), [
        'programDigest',
        'reader',
        'version',
        'witnessDigest',
      ])
      assert.equal(engine.reader, reader)
      assert.match(engine.version, /^[0-9]+(?:[.-][0-9]+)*$/)
      for (const key of ['programDigest', 'witnessDigest'])
        assert.match(engine[key], /^[a-f0-9]{64}$/)
      assert.deepEqual(await inspectReader(reader), engine)
      for (const { file, width, height, text } of labels) {
        const bytes = await readFile(join(root, file))
        const result = readImage(engine, bytes)
        bytes.fill(0)
        assert.deepEqual(await result, reader === 'tesseract' ? { text } : { width, height })
      }
      for (const field of ['programDigest', 'version', 'witnessDigest']) {
        const wrong =
          field === 'version'
            ? engine.version + '.99'
            : (engine[field][0] === '0' ? '1' : '0') + engine[field].slice(1)
        await assert.rejects(readImage({ ...engine, [field]: wrong }, probePng()), {
          message: 'RASTER_READER_CHANGED',
        })
      }
    },
  )
