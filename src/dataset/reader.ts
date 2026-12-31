import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { parse } from 'csv-parse/sync'

export const formats = ['csv', 'tsv', 'json', 'sqlite', 'xlsx', 'ods'] as const
type Format = (typeof formats)[number]
export type DatasetSource = Readonly<{ file: string; sourceDigest: string; format: Format }>
export type Table = { headers: string[]; rows: string[][] }
export const maxRows = 2048,
  maxColumns = 64

export class DatasetError extends Error {
  constructor(code: string) {
    super('DATASET_' + code)
  }
}
function checkSize(rows: number, columns: number) {
  if (rows < 2 || rows > maxRows || columns < 2 || columns > maxColumns)
    throw new DatasetError('SIZE')
}
const validText = (s: string) => Buffer.from(s, 'utf8').toString('utf8') === s
export function normalized(name: string) {
  if (!name.trim() || name.length > 120 || /[\p{Cc}\p{Cf}]/u.test(name) || !validText(name))
    throw new DatasetError('COLUMN_NAME')
  return name.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
}

export function sensitive(header: string) {
  const s = header.replace(/[^\p{L}\p{N}]/gu, '')
  return (
    /password|passwd|passcode|passphrase|secret|apikey|authkey|authcode|username|fullname|firstname|lastname|privatekey|accesskey|authorization|cookie|token|credential|session|email|phone|mobile|address|bankaccount|creditcard|cardnumber|nationalid|passport|birthdate|dateofbirth|socialsecurity|^(?:pwd|ssn|otp|login|auth|iban|dob)$/.test(
      s,
    ) ||
    /密码|密碼|口令|密钥|密鑰|令牌|凭证|憑證|验证码|驗證碼|手机|電話|电话|住址|地址|身份证|身份證|证件号|银行卡|銀行卡|信用卡|用户名|用戶名|姓名|账号|帳號|邮箱|郵箱|电子邮件|出生日期/.test(
      s,
    )
  )
}

export function keyValue(value: string) {
  if (
    value.length < 1 ||
    value.length > 256 ||
    value !== value.trim() ||
    /[\p{Cc}\p{Cf}]/u.test(value) ||
    Buffer.from(value).toString() !== value
  )
    return
  return value.normalize('NFC')
}
export function inspectKey(rows: string[][], n: number) {
  const index = new Map<string, string[]>()
  for (const row of rows) {
    const key = keyValue(row[n - 1]!)
    if (key === undefined) return { error: 'INVALID_KEY' } as const
    if (index.has(key)) return { error: 'DUPLICATE_KEY' } as const
    index.set(key, row)
  }
  return { index } as const
}

function json(source: string): Table {
  const raw: unknown = JSON.parse(source)
  if (!Array.isArray(raw) || !raw.length) throw new DatasetError('JSON_SHAPE')
  const items: Record<string, unknown>[] = []
  for (const row of raw) {
    if (row === null || typeof row !== 'object' || Array.isArray(row))
      throw new DatasetError('JSON_SHAPE')
    items.push(row)
  }
  const first = items[0]!
  const width = Object.keys(first).length
  checkSize(items.length, width)
  // JSON.parse keeps only the last duplicate property. After checking JSON
  // syntax, count the actual member names and retain the first row's order,
  // including numeric labels. Escaped quotes in string values stay in one token.
  let count = 0
  const headers: string[] = []
  for (const token of source.matchAll(/("(?:\\.|[^"\\])*")\s*(:)?/g)) {
    if (!token[2]) continue
    if (count < width) headers.push(JSON.parse(token[1]!) as string)
    count++
  }
  if (count !== items.reduce((sum, row) => sum + Object.keys(row).length, 0))
    throw new DatasetError('JSON_DUPLICATE_OR_NESTED')
  const rows = items.map((row) => {
    if (Object.keys(row).length !== width) throw new DatasetError('JSON_SHAPE')
    return headers.map((key) => {
      if (!Object.hasOwn(row, key)) throw new DatasetError('JSON_SHAPE')
      const v = row[key]
      if (
        typeof first[key] !== typeof v ||
        !(
          typeof v === 'string' ||
          typeof v === 'boolean' ||
          (typeof v === 'number' &&
            Number.isFinite(v) &&
            (!Number.isInteger(v) || Number.isSafeInteger(v)))
        )
      )
        throw new DatasetError('JSON_VALUE')
      return String(v)
    })
  })
  return { headers, rows }
}

export async function decode(bytes: Buffer, format: Format): Promise<Table> {
  try {
    let data: Table
    if (format === 'ods') {
      const { readOds } = await import('./ods.js')
      data = await readOds(bytes)
    } else if (format === 'xlsx') {
      const { readWorkbook } = await import('./xlsx.js')
      data = await readWorkbook(bytes)
    } else if (format === 'sqlite') {
      validateImage(bytes)
      const { readSqlite } = await import('./sqlite.js')
      data = await readSqlite(bytes)
    } else {
      const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      if (source.includes('\0')) throw new DatasetError('INVALID_TEXT')
      if (format === 'json') data = json(source)
      else {
        const records = parse(source, {
          delimiter: format === 'tsv' ? '\t' : ',',
          record_delimiter: ['\r\n', '\n', '\r'],
          columns: false,
          cast: false,
          relax_quotes: false,
          relax_column_count: false,
          on_record(record, context) {
            if (context.records > maxRows + 1 || record.length > maxColumns)
              throw new DatasetError('SIZE')
            return record
          },
        })
        const [headers, ...rows] = records
        if (!headers) throw new DatasetError('SIZE')
        data = { headers, rows }
      }
    }
    checkSize(data.rows.length, data.headers.length)
    const headers = data.headers.map(normalized)
    if (new Set(headers).size !== headers.length) throw new DatasetError('DUPLICATE_COLUMN')
    if (headers.some(sensitive)) throw new DatasetError('SENSITIVE_COLUMN')
    for (const row of data.rows) {
      if (row.length !== headers.length) throw new DatasetError('ROW_SHAPE')
      for (const value of row) {
        if (
          value.length > 4096 ||
          !validText(value) ||
          /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)
        )
          throw new DatasetError('INVALID_TEXT')
      }
    }
    return { headers, rows: data.rows }
  } catch (e) {
    if (e instanceof DatasetError) throw e
    throw new DatasetError('INVALID_DATA')
  }
}

function validateImage(bytes: Buffer) {
  if (
    bytes.length < 512 ||
    bytes.length > 512 * 1024 ||
    !bytes.subarray(0, 16).equals(Buffer.from('SQLite format 3\0'))
  )
    throw new DatasetError('SQLITE_HEADER')
  if (bytes[18] !== 1 || bytes[19] !== 1) throw new DatasetError('SQLITE_JOURNAL')
  const size = bytes.readUInt16BE(16)
  const page = size === 1 ? 65536 : size
  if (
    page < 512 ||
    (page & (page - 1)) !== 0 ||
    bytes.readUInt32BE(28) * page !== bytes.length ||
    bytes.readUInt32BE(24) !== bytes.readUInt32BE(92) ||
    bytes.readUInt32BE(56) !== 1
  )
    throw new DatasetError('SQLITE_HEADER')
}

async function standalone(file: string) {
  for (const sidecar of ['-wal', '-shm', '-journal']) {
    const absent = await lstat(file + sidecar).then(
      () => false,
      (e) => e.code === 'ENOENT',
    )
    if (!absent) throw new DatasetError('SQLITE_JOURNAL')
  }
}

// Hash the very bytes that will be parsed. Reject links, non-regular files,
// growth and concurrent replacement. Never pass a manifest field to open().
export async function snapshot(path: string) {
  try {
    const file = resolve(path)
    const ext = extname(file).slice(1).toLowerCase()
    const format = ext === 'db' || ext === 'sqlite3' ? 'sqlite' : formats.find((f) => f === ext)
    if (!format) throw new DatasetError('FORMAT')
    if (format === 'sqlite') await standalone(file)
    const before = await lstat(file)
    if (!before.isFile() || !before.size || before.size > 512 * 1024)
      throw new DatasetError('SOURCE')
    const fh = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const bytes = Buffer.alloc(before.size + 1)
      let total = 0
      while (total < bytes.length) {
        const { bytesRead } = await fh.read(bytes, total, bytes.length - total, total)
        if (!bytesRead) break
        total += bytesRead
      }
      const after = await fh.stat()
      if (
        !after.isFile() ||
        total !== before.size ||
        after.size !== before.size ||
        before.dev !== after.dev ||
        before.ino !== after.ino ||
        before.ctimeMs !== after.ctimeMs
      )
        throw new DatasetError('SOURCE')
      const data = bytes.subarray(0, total)
      if (format === 'sqlite') {
        await standalone(file)
        validateImage(data)
      }
      const sourceDigest = createHash('sha256').update(data).digest('hex')
      return { source: Object.freeze({ file, sourceDigest, format }), bytes: data }
    } finally {
      await fh.close()
    }
  } catch (error) {
    if (error instanceof DatasetError) throw error
    throw new DatasetError('SOURCE')
  }
}

export async function loadDatasets(paths: string[] = []) {
  const result = new Map<string, DatasetSource>()
  for (const path of paths) {
    const { source, bytes } = await snapshot(path)
    if (result.has(source.sourceDigest)) throw new DatasetError('DUPLICATE_SOURCE')
    await decode(bytes, source.format)
    result.set(source.sourceDigest, source)
  }
  return result
}
