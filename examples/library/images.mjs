import assert from 'node:assert/strict'
import { fixtures } from '../raster/fixtures.mjs'
import { dimensions, ocr, readers } from '../raster/task.mjs'

export async function includeImages(root, run, save) {
  const samples = (await fixtures(root)).slice(0, 3)
  const { sourceDigest } = await run('review-images', 'images.json')
  async function learn(name, selected, output) {
    const file = name + '-lesson.json'
    await save(
      file,
      samples.map((r) => ({ input: { image: r.image }, output: output(r) })),
    )
    const result = await run(
      'learn-image',
      'images.json',
      '--examples',
      file,
      '--name',
      name,
      '--tools',
      'tools',
      '--confirm-images',
      '--expect-images',
      sourceDigest,
      ...selected.flatMap((id) => ['--reader', id]),
    )
    assert.deepEqual(result.readers, selected)
    assert.equal(result.sourceDigest, sourceDigest)
    assert.equal(result.heldOut, 1)
    return result
  }
  const measured = await learn('measure', dimensions, (r) => ({
    wide: r.width,
    tall: r.height,
    area: String(Number(r.width) * Number(r.height)),
  }))
  const printed = await learn('read_mark', ocr, (r) => ({ serial: r.text }))
  await save('raster.json', [measured, printed])
  return ['--allow-images', 'images.json', ...readers.flatMap((id) => ['--allow-reader', id])]
}
