import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { writeWorkbook } from '../xlsx/workbook.mjs'

// The same business data, deliberately different labels, column order and storage.
const schedule = [
  ['SKY-01', '银河厅', 25, '逆行的行星'],
  ['SKY-02', '极光厅', 42, '太阳风来信'],
  ['SKY-03', '月球厅', 18, '蓝色地平线'],
  ['SKY-04', '星云厅', 35, '恒星的诞生'],
  ['SKY-05', '银河厅', 48, '穿过银心'],
  ['SKY-06', '星云厅', 32, '猎户座之冬'],
  ['SKY-07', '极光厅', 16, '北极之窗'],
  ['SKY-08', '月球厅', 27, '静海漫步'],
]
const sql = `import json, sqlite3, sys
db = sqlite3.connect(':memory:')
db.execute('CREATE TABLE programs (duration INTEGER, title TEXT, code TEXT PRIMARY KEY, venue TEXT)')
db.executemany('INSERT INTO programs VALUES (?,?,?,?)', json.loads(sys.argv[1]))
db.commit()
sys.stdout.buffer.write(db.serialize())
db.close()`

export const rows = schedule.slice(0, 4).map(([id, room, length]) => [id, room, String(length)])
export async function samples(root, load, alternative = false) {
  const shows = alternative
    ? schedule.map(([id, h, m, t]) => [id, h, id === 'SKY-08' ? 11 : m, t])
    : schedule
  const csv = join(root, 'schedule.csv'),
    sqlite = join(root, 'programs.sqlite'),
    xlsx = join(root, 'screenings.xlsx')
  const options = { mode: 0o600, flag: 'wx' }
  await writeFile(
    csv,
    [['场次', '影厅', '分钟', '片名'], ...shows].map((r) => r.join(',')).join('\n') + '\n',
    options,
  )
  await writeWorkbook(xlsx, [
    ['影片', '放映厅', '排片号', '片长'],
    ...shows.map(([id, h, m, t]) => [t, h, id, m]),
  ])
  const { sqlitePython } = await load('dataset/sqlite')
  const python = await sqlitePython()
  if (!python) return [csv, xlsx]
  const ordered = shows.map(([id, h, m, t]) => [m, t, id, h])
  const { stdout } = await promisify(execFile)(
    python,
    ['-I', '-S', '-B', '-X', 'utf8', '-c', sql, JSON.stringify(ordered)],
    { encoding: 'buffer', cwd: '/', env: { PATH: '/usr/bin:/bin' }, timeout: 4000 },
  )
  await writeFile(sqlite, stdout, options)
  return [csv, sqlite, xlsx]
}
