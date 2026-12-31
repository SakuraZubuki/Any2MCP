import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile, symlink, copyFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { digest, validatePNG, snapshot, loadCollections } from '../dist/raster/collection.js'
import { learnImage, runRaster, rasterContract } from '../dist/raster/index.js'
import { inputDomain } from '../dist/generate/domains.js'
import { resolveGrants } from '../dist/grants.js'
import { catalog } from '../dist/catalog.js'
import { fixtures } from '../examples/raster/fixtures.mjs'
import { commands, using } from '../examples/walkthrough/support.mjs'
const native = {
  skip:
    process.env.ANY2MCP_RASTER_TEST !== '1' && 'set ANY2MCP_RASTER_TEST=1 on a trusted reader host',
}

async function folder(t) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-raster-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const rows = await fixtures(root)
  const local = (p) => join(root, p)
  const cli = commands(root)
  const { items } = await cli.read('images.json')
  const examples = rows.slice(0, 4).map((r) => ({
    input: { image: r.image },
    output: { wide: r.width, tall: r.height, size: String(+r.width * +r.height) },
  }))
  return { local, rows, items, examples, manifest: local('images.json'), ...cli }
}
function chunk(name, b) {
  const out = Buffer.alloc(12 + b.length)
  out.writeUInt32BE(b.length)
  out.write(name, 4)
  b.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4)
  return out
}
function png(
  w,
  h,
  { color = 0, filter = 0, depth = 8, interlace = 0, extra = [], length, tail = [] } = {},
) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(w)
  header.writeUInt32BE(h, 4)
  header[8] = depth
  header[9] = color
  header[12] = interlace
  const lines = Buffer.alloc(length ?? (w * ([1, 0, 3, 0, 2, 0, 4][color] || 1) + 1) * h, 0)
  lines[0] = filter
  const data = Buffer.concat([deflateSync(lines), ...tail])
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    ...extra,
    chunk('IDAT', data.subarray(0, 2)),
    chunk('IDAT', data.subarray(2)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
test('raster accepts exact split streams of 8-bit grey, RGB and alpha scanlines', () => {
  for (const color of [0, 2, 4, 6])
    for (const filter of [0, 1, 2, 3, 4])
      assert.deepEqual(validatePNG(png(2, 3, { color, filter })), { width: 2, height: 3 })
})
test('raster rejects malformed lengths, CRC, filters, metadata, extra streams, excess output and oversized dimensions', () => {
  const good = png(2, 3)
  const corrupt = Buffer.from(good)
  corrupt[30] ^= 1
  for (const b of [
    corrupt,
    good.subarray(0, -1),
    Buffer.concat([good, good]),
    Buffer.alloc(0),
    png(0, 2),
    png(4097, 1),
    png(4096, 1025, { length: 2 }),
    png(1, 4097),
    ...[
      { filter: 5 },
      { color: 3 },
      { interlace: 1 },
      { depth: 16 },
      { length: 8 },
      { length: 10 },
      { length: 1024 * 1024 },
      { extra: [chunk('tEXt', Buffer.from('key\0data'))] },
      { tail: [deflateSync(Buffer.alloc(0))] },
    ].map((o) => png(2, 3, o)),
  ])
    assert.throws(() => validatePNG(b), /RASTER_IMAGE/)
})
test('collection identity survives moves, order and renames, but tracks ID to byte assignments', async (t) => {
  const { manifest, local, items, save } = await folder(t)
  const a = await snapshot(manifest)
  assert.equal(a.items.size, 8)
  await copyFile(local('label1.png'), local('copy.png'))
  items[0].file = 'copy.png'
  await save('again.json', { version: 1, items: items.reverse() })
  assert.equal((await snapshot(local('again.json'))).sourceDigest, a.sourceDigest)
  await assert.rejects(loadCollections([manifest, local('again.json')]), /GRANT_INVALID/)
  ;[items[0].file, items[1].file] = [items[1].file, items[0].file]
  await save('other.json', { version: 1, items })
  assert.notEqual((await snapshot(local('other.json'))).sourceDigest, a.sourceDigest)
})
test('collection denies paths, duplicates, symlinks, oversized lists and unknown fields before native execution', async (t) => {
  const { local, manifest, items } = await folder(t)
  await symlink(manifest, local('link.json'))
  await assert.rejects(snapshot(local('link.json')), /RASTER_COLLECTION/)
  await symlink(local('label2.png'), local('link.png'))
  await copyFile(local('label3.png'), local('copy.png'))
  for (const item of [
    { id: 'not-a-path', file: '../label4.png' },
    { id: 'label1', file: 'label5.png' },
    { id: 'LABEL1', file: 'label5.png' },
    { id: 'new', file: 'link.png' },
    { id: 'new', file: 'copy.png' },
    { id: 'new', file: 'label4.png', extra: 'x' },
    { id: 'new', file: 'label1.png' },
    { id: '../', file: 'label6.png' },
  ]) {
    await writeFile(manifest, JSON.stringify({ version: 1, items: [...items.slice(0, 3), item] }))
    await assert.rejects(snapshot(manifest), /RASTER_COLLECTION/)
  }
  for (const text of [
    '{"version":1,"version":1,"items":' + JSON.stringify(items) + '}',
    JSON.stringify({ version: 1, items: Array(65).fill(items[0]) }),
  ]) {
    await writeFile(manifest, text)
    await assert.rejects(snapshot(manifest), /RASTER_COLLECTION/)
  }
  await assert.rejects(loadCollections(Array(9).fill(manifest)), /GRANT_LIMIT/)
})
test('image learning rejects mixed scopes, stale previews, repeated IDs, inconsistent examples and constant training', async (t) => {
  const { manifest, examples } = await folder(t)
  const trial = (rows = examples, readers = ['magick'], pin) =>
    learnImage(manifest, 'measure', rows, readers, pin)
  await assert.rejects(trial(examples, ['magick', 'tesseract']), /RASTER_READERS/)
  await assert.rejects(trial(examples, ['magick'], digest('old')), /RASTER_CHANGED/)
  for (const rows of [
    examples.slice(0, 2),
    [examples[0], ...examples],
    [...examples.slice(0, 3), { input: { image: 'missing' }, output: examples[0].output }],
    examples.map((r, i) => (i === 1 ? { ...r, output: { wide: r.output.wide } } : r)),
  ])
    await assert.rejects(trial(rows), /RASTER_EXAMPLES/)
  await assert.rejects(
    trial(examples.map((r) => ({ ...r, output: { key: 'fixed' } }))),
    /NO_VARIATION/,
  )
})
test(
  'a held-out non-square cannot disambiguate width and height learned from squares',
  native,
  async (t) => {
    const { local, manifest } = await folder(t)
    for (const n of [1, 2]) await writeFile(local('label' + n + '.png'), png(n + 11, n + 11))
    const examples = ['12', '13', '268'].map((v, i) => ({
      input: { image: 'label' + (i + 1) },
      output: { edge: v },
    }))
    await assert.rejects(learnImage(manifest, 'square', examples, ['magick']), /RASTER_AMBIGUOUS/)
  },
)
test(
  'learning rejects duplicate projections, incorrect observations and wrong holdouts',
  native,
  async (t) => {
    const { manifest, examples } = await folder(t)
    const trial = (rows) => learnImage(manifest, 'measure', rows, ['magick'])
    await assert.rejects(
      trial(examples.map((r) => ({ ...r, output: { a: r.output.wide, b: r.output.wide } }))),
      /DUPLICATE_FIELD/,
    )
    examples.at(-1).output.wide = 'bad'
    await assert.rejects(trial(examples), /RASTER_HOLDOUT/)
    examples[0].output.wide = 'also bad'
    await assert.rejects(trial(examples), /RASTER_NO_MATCH/)
  },
)
test(
  'multi-reader scopes and pins reach stdio, reject drift and exclude image data from evidence',
  native,
  async (t) => {
    const { local, manifest, rows, save, run, read, examples } = await folder(t)
    const source = await snapshot(manifest)
    await save('examples.json', examples)
    const r = await run(
      'learn-image',
      'images.json',
      '--reader',
      'magick',
      '--reader',
      'exiftool',
      '--expect-images',
      source.sourceDigest,
      '--examples',
      'examples.json',
      '--tools',
      't',
      '--name',
      'measure',
      '--confirm-images',
    )
    assert.equal(r.training, 3)
    assert.equal(r.heldOut, 1)
    const tool = await read('t/measure.json')
    assert.equal(r.fingerprint, tool.evidence.fingerprint)
    const c = tool.contract
    assert.deepEqual(
      c.fields.map((f) => f.field),
      ['pixels', 'height', 'width'],
    )
    assert.doesNotMatch(JSON.stringify(tool), /label1|images\.json|\.png|\/Users\//)
    const args = catalog([tool]).tools[0].args
    assert.deepEqual(args, [
      '--allow-reader',
      'magick',
      '--allow-reader',
      'exiftool',
      '--allow-images',
      'REVIEWED_IMAGE_COLLECTION',
      '--only',
      'measure',
    ])
    assert.ok(inputDomain(c)('image', 'label8'))
    assert.ok(!inputDomain(c)('image', 'other'))
    const policy = {
      allowOrigin: [],
      allowWrite: [],
      allowImages: [manifest],
      allowReader: ['magick', 'exiftool', 'tesseract'],
    }
    const grants = await resolveGrants(policy)
    assert.deepEqual(grants.scope(grants.authorize([tool])).allowReader, ['magick', 'exiftool'])
    for (const delta of [{ allowImages: [] }, { allowReader: ['magick'] }, { allowReader: [] }]) {
      const limited = await resolveGrants({ ...policy, ...delta })
      assert.deepEqual(limited.authorize([tool]), [])
    }
    assert.throws(() => rasterContract.parse({ ...c, engines: [c.engines[0], c.engines[0]] }))
    assert.throws(() => rasterContract.parse({ ...c, outputs: c.outputs.slice().reverse() }))
    const altered = structuredClone(c)
    altered.engines[0].programDigest = digest('changed')
    await assert.rejects(runRaster(altered, { image: 'label1' }, grants.images), /READER_CHANGED/)
    const conf = await run(
      'config',
      '--tools',
      't',
      ...args.map((v) => (v === 'REVIEWED_IMAGE_COLLECTION' ? manifest : v)),
    )
    const config = conf.mcpServers.any2mcp
    assert.ok(config.args.includes('--pin'))
    const pinned = config.args[config.args.indexOf('--pin') + 1]
    assert.equal(pinned, grants.scope([tool]).pin)
    await assert.rejects(run('config', '--tools', 't', '--pin', pinned), /TEAM_REVISION_CHANGED/)
    await using(config, async ({ call, request }) => {
      for (const { image, width, height } of rows.slice(4))
        assert.deepEqual(await call('measure', { image }), {
          wide: width,
          tall: height,
          size: String(+width * +height),
        })
      assert.ok((await request('measure', { image: 'label1.png' })).isError)
      const file = local('label7.png')
      const before = await readFile(file)
      await writeFile(file, png(312, 138))
      const failed = await request('measure', { image: 'label1' })
      assert.ok(failed.isError)
      assert.match(failed.content[0].text, /RASTER_FAILED/)
      await writeFile(file, before)
      assert.deepEqual(await call('measure', { image: 'label1' }), examples[0].output)
    })
  },
)
test(
  'pinned add-only revalidation preserves previous cases and images, publishes a separate callable tool',
  native,
  async (t) => {
    const { local, manifest, examples, run, read, save, items } = await folder(t)
    await save('examples.json', examples)
    await save('old.json', { version: 1, items: items.slice(0, 6) })
    const learn = (file, dir, ...extra) =>
      run(
        'learn-image',
        file,
        '--reader',
        'magick',
        '--examples',
        'examples.json',
        '--name',
        'measure',
        '--tools',
        dir,
        '--confirm-images',
        ...extra,
      )
    const a = await learn('old.json', 'first')
    const old = await read(a.file)
    const review = ['--previous', a.file, '--pin', a.fingerprint]
    await assert.rejects(
      learn('images.json', 'second', '--previous', a.file, '--pin', digest('wrong')),
      /RASTER_PIN/,
    )
    const b = await learn('images.json', 'second', ...review)
    assert.equal(b.added, 2)
    assert.equal(b.changedReaders, false)
    assert.equal(b.changedSource, true)
    assert.notEqual(a.fingerprint, b.fingerprint)
    const grants = await resolveGrants({
      allowImages: [manifest],
      allowOrigin: [],
      allowWrite: [],
      allowReader: ['magick'],
    })
    const [accepted] = grants.authorize([old, await read(b.file)])
    assert.equal(accepted.evidence.fingerprint, b.fingerprint)
    assert.equal(
      (await runRaster(accepted.contract, { image: 'label8' }, grants.images)).wide,
      '298',
    )
    assert.match(JSON.stringify(await run('diff', 'second', '--tools', 'first')), /snapshotDigest/)
    await assert.rejects(learn('images.json', 'second', ...review), /already exists/)
    await writeFile(local('examples.json'), JSON.stringify(examples.slice(1)))
    await assert.rejects(learn('images.json', 'third', ...review), /RASTER_BASELINE/)
    await writeFile(local('examples.json'), JSON.stringify(examples))
    await writeFile(local('label6.png'), png(278, 124))
    await assert.rejects(learn('images.json', 'third', ...review), /RASTER_BASELINE/)
    assert.deepEqual(await read(a.file), old)
  },
)
