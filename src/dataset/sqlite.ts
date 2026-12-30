import { execFile } from 'node:child_process'
import { z } from 'zod'
import { DatasetError, maxColumns, maxRows, type Table } from './reader.js'

const pythonOptions = ['-I', '-S', '-B', '-X', 'utf8', '-c']
const limits = {
  shell: false,
  cwd: '/',
  timeout: 4000,
  killSignal: 'SIGKILL',
  maxBuffer: 1024 * 1024,
  env: { PATH: '/usr/bin:/bin', LANG: 'C', LC_ALL: 'C' },
  encoding: 'buffer',
} as const
const probe =
  'import sqlite3 as s,sys\nsys.exit(0 if sys.version_info >= (3,11) and s.sqlite_version_info >= (3,37,0) and hasattr(s.Connection,"deserialize") and hasattr(s.Connection,"setlimit") else 1)'

async function locate() {
  if (process.platform === 'win32') return
  for (const file of [
    '/opt/homebrew/bin/python3',
    '/usr/local/bin/python3',
    '/usr/bin/python3',
    '/bin/python3',
  ]) {
    const supported = await new Promise<boolean>((resolve) => {
      const p = execFile(file, [...pythonOptions, probe], limits, (err) => resolve(!err))
      p.stdin?.end()
    })
    if (supported) return file
  }
}
let found: Promise<string | undefined> | undefined
export function sqlitePython() {
  return (found ??= locate())
}

const reader = String.raw`# Isolated worker. Only the reviewed image is read from stdin. No path,
# lookup value, column or command-line option is supplied by the caller.
import json, math, re, sqlite3 as sql, sys, time

def ensure(value):
    if not value:
        raise ValueError()

def definition(db):
    objects = db.execute("SELECT type,name,tbl_name,rootpage,sql FROM main.sqlite_schema LIMIT 3").fetchall()
    tables = [row for row in objects if row[0] == 'table']
    ensure(len(tables) == 1 and len(objects) <= 2)
    _, name, owner, page, ddl = tables[0]
    ensure(name == owner and page > 1 and not name.lower().startswith("sqlite_"))
    ensure(re.fullmatch(r"[^\W\d]\w{0,62}", name))

    # Accept only a small, declarative CREATE TABLE grammar, even if a
    # more elaborate schema would happen to yield the same visible columns.
    match = re.fullmatch(
        r'CREATE\s+TABLE\s+("[\w]+"|\w+)\s*\(([^()]*)\)\s*(STRICT)?\s*',
        ddl, re.IGNORECASE)
    ensure(match and match[1].strip('"') == name)
    headers, types = [], []
    primary = 0
    for part in match[2].split(','):
        col = re.fullmatch(
            r'("[\w -]{1,120}"|[^\W\d]\w{0,119})\s+(TEXT|INTEGER|INT|REAL)'
            r'((?:\s+(?:NOT\s+NULL|PRIMARY\s+KEY)){0,2})',
            part.strip(), re.IGNORECASE)
        ensure(col)
        headers.append(col[1].strip('"'))
        types.append(col[2].upper())
        primary += col[3].upper().count('PRIMARY')
    ensure(2 <= len(headers) <= 64 and primary <= 1)
    for kind, index, owner, root, statement in objects:
        if kind == 'table':
            continue
        ensure(kind == 'index' and primary == 1 and owner == name and
               index == 'sqlite_autoindex_' + name + '_1' and root > 1 and statement is None)
    listing = db.execute("PRAGMA main.table_list").fetchall()
    ordinary = [row for row in listing if row[1] != "sqlite_schema"]
    ensure(len(ordinary) == 1 and ordinary[0][:5] == ("main", name, "table", len(headers), 0))
    return name, headers, types

def convert(value, kind):
    if kind == 'TEXT':
        ensure(isinstance(value, str))
    elif kind == 'REAL':
        ensure(isinstance(value, float) and math.isfinite(value))
    else:
        ensure(isinstance(value, int))
    text = str(value)
    ensure(len(text) <= 4096 and '\x00' not in text)
    return text

def read(db):
    data = sys.stdin.buffer.read(524289)
    ensure(512 <= len(data) <= 524288 and data[18:20] == b'\x01\x01')
    db.execute("PRAGMA temp_store = MEMORY")
    db.execute("PRAGMA trusted_schema = OFF")
    for limit, size in [
        (sql.SQLITE_LIMIT_LENGTH, 262144), (sql.SQLITE_LIMIT_SQL_LENGTH, 16384),
        (sql.SQLITE_LIMIT_COLUMN, 64), (sql.SQLITE_LIMIT_TRIGGER_DEPTH, 0),
        (sql.SQLITE_LIMIT_EXPR_DEPTH, 16), (sql.SQLITE_LIMIT_ATTACHED, 0),
        (sql.SQLITE_LIMIT_COMPOUND_SELECT, 1)]:
        db.setlimit(limit, size)
    db.deserialize(data)
    db.execute("PRAGMA query_only = ON")
    ensure(db.execute("PRAGMA query_only").fetchone() == (1,))
    ensure(db.execute("PRAGMA trusted_schema").fetchone() == (0,))
    ensure(db.execute("PRAGMA temp_store").fetchone() == (2,))
    deadline = time.monotonic() + 1.5
    ticks = 0
    def progress():
        nonlocal ticks
        ticks += 1
        return ticks > 500 or time.monotonic() > deadline
    db.set_progress_handler(progress, 1000)

    permitted = {'sqlite_master'}
    def authorize(action, item, arg, database, source):
        if source is None:
            if action == sql.SQLITE_SELECT:
                return sql.SQLITE_OK
            if action == sql.SQLITE_READ and database == 'main' and item in permitted:
                return sql.SQLITE_OK
            if action == sql.SQLITE_PRAGMA and database == 'main' and item == 'table_list' and arg is None:
                return sql.SQLITE_OK
        return sql.SQLITE_DENY
    db.set_authorizer(authorize)
    name, headers, types = definition(db)
    permitted.clear()
    permitted.add(name)
    # SQLite cannot bind an identifier. The only variable is the verified
    # single identifier from sqlite_schema. Never use an input row or file name.
    cursor = db.execute('SELECT * FROM main."' + name + '" NOT INDEXED LIMIT 2049')
    ensure([col[0] for col in cursor.description] == headers)
    rows = []
    for row in cursor:
        ensure(len(rows) < 2048 and len(row) == len(types))
        rows.append([convert(value, kind) for value, kind in zip(row, types)])
    ensure(len(rows) >= 2)
    payload = json.dumps({"headers": headers, "rows": rows}, ensure_ascii=False,
                         separators=(',', ':')).encode('utf-8')
    ensure(len(payload) <= 1048576)
    return payload

try:
    db = sql.connect(':memory:', isolation_level=None, cached_statements=0)
    try:
        payload = read(db)
    finally:
        db.close()
    sys.stdout.buffer.write(payload)
except Exception:
    sys.exit(1)`
const result = z.strictObject({
  headers: z.array(z.string()).min(2).max(maxColumns),
  rows: z.array(z.array(z.string()).min(2).max(maxColumns)).min(2).max(maxRows),
})

export async function readSqlite(bytes: Buffer): Promise<Table> {
  const python = await sqlitePython()
  if (!python) throw new DatasetError('SQLITE_UNAVAILABLE')
  return new Promise((resolve, reject) => {
    const fail = () => reject(new DatasetError('SQLITE_REJECTED'))
    const child = execFile(python, [...pythonOptions, reader], limits, (error, out) => {
      if (error) return fail()
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(out)
        resolve(result.parse(JSON.parse(text)))
      } catch {
        fail()
      }
    })
    child.stdin?.once('error', fail)
    child.stdin?.end(bytes)
  })
}
