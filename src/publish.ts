import { lstat, mkdir, rename, rmdir } from 'node:fs/promises'

// On POSIX an empty directory can be replaced by rename. Reserve the name
// exclusively first so concurrent promotions do not overwrite one another.
// On Windows renaming a directory to an existing directory already fails.
export async function publish(stage: string, target: string) {
  if (process.platform === 'win32') return rename(stage, target)
  await mkdir(target, { mode: 0o700 })
  const reservation = await lstat(target)
  try {
    await rename(stage, target)
  } catch (e) {
    const remains = await lstat(target).catch(() => null)
    if (remains && remains.dev === reservation.dev && remains.ino === reservation.ino)
      await rmdir(target).catch(() => {})
    throw e
  }
}
