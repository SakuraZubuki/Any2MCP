import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { sqlitePython } from '../../dist/dataset/sqlite.js'

// Generate a fresh synthetic snapshot without opening a database file.
const sample = `import sqlite3, sys
db = sqlite3.connect(':memory:')
db.execute('CREATE TABLE "馆藏" ("编号" TEXT PRIMARY KEY, "书名" TEXT NOT NULL, "展厅代码" TEXT, "页数" INTEGER, "价格" REAL)')
db.executemany("INSERT INTO 馆藏 VALUES (?,?,?,?,?)", [
    ('001', '长河', 'H-10', 127, 12.5),
    ('002', '海风', 'H-20', 200, 18.75),
    ('003', '远山', 'H-30', 302, 24.0)])
if len(sys.argv) == 2 and sys.argv[1] == 'additional':
    db.executemany("INSERT INTO 馆藏 VALUES (?,?,?,?,?)", [
        (f'{i:03}', f'图册 {i}', f'H-{(i-1)%3+1}0', 110+i, 15.0) for i in range(4,14)])
db.commit()
sys.stdout.buffer.write(db.serialize())
db.close()`

export async function libraryImage(additional = false) {
  const python = await sqlitePython()
  if (!python) throw new Error('DATASET_SQLITE_UNAVAILABLE')
  const { stdout } = await promisify(execFile)(
    python,
    ['-I', '-S', '-B', '-X', 'utf8', '-c', sample, ...(additional ? ['additional'] : [])],
    {
      encoding: 'buffer',
      cwd: '/',
      env: { PATH: '/usr/bin:/bin' },
      timeout: 4000,
    },
  )
  return stdout
}
