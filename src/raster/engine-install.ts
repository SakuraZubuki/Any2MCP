import { constants } from 'node:fs'
import { access, lstat, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { bounded, digest } from './collection.js'

export const readers = Object.freeze(['magick', 'exiftool', 'sips', 'tesseract'] as const)
export type Reader = (typeof readers)[number]

const unavailable = () => new Error('RASTER_READER_UNAVAILABLE')

async function fileDigest(path: string) {
  if ((await lstat(path)).mode & 0o002) throw unavailable()
  return digest(await bounded(path, 48 * 1024 * 1024))
}

// Never follow PATH or environment-supplied model locations. Homebrew
// typically links a stable bin name into a versioned package directory.
async function locate(paths: string[], pkg: string, suffix: string) {
  for (const target of paths) {
    let path: string
    try {
      path = await realpath(target)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw unavailable()
    }
    const allowed = ['/opt/homebrew', '/usr/local'].some((root) => {
      const prefix = root + '/Cellar/' + pkg + '/'
      if (!path.startsWith(prefix)) return false
      const version = path.slice(prefix.length).split('/')[0]!
      return /^[0-9][a-zA-Z0-9._+-]*$/.test(version) && path === prefix + version + '/' + suffix
    })
    if (path !== target && !allowed) throw unavailable()
    return path
  }
  throw unavailable()
}

export async function installation(reader: Reader) {
  try {
    if (
      !readers.includes(reader) ||
      process.platform === 'win32' ||
      (reader === 'sips' && process.platform !== 'darwin')
    )
      throw unavailable()
    const roots =
      reader === 'sips' ? ['/usr'] : ['/usr', '/opt/homebrew', '/usr/local', '/opt/local']
    const executable = await locate(
      roots.map((root) => join(root, 'bin', reader)),
      reader === 'magick' ? 'imagemagick' : reader,
      'bin/' + reader,
    )
    await access(executable, constants.X_OK)
    const programDigest = await fileDigest(executable)
    if (reader !== 'tesseract') return { reader, executable, programDigest }
    const model = await locate(
      [
        join(dirname(dirname(executable)), 'share/tessdata/eng.traineddata'),
        '/usr/share/tesseract-ocr/5/tessdata/eng.traineddata',
        '/usr/share/tesseract-ocr/4.00/tessdata/eng.traineddata',
      ],
      'tesseract',
      'share/tessdata/eng.traineddata',
    )
    return {
      reader,
      executable,
      programDigest,
      model: dirname(model),
      modelDigest: await fileDigest(model),
    }
  } catch {
    throw unavailable()
  }
}
export type Installation = Awaited<ReturnType<typeof installation>>
