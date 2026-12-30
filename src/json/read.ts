import { request } from 'node:http'
import { localOrigin, pathName } from '../primitives.js'
import { JsonFailure, type Paging } from './contract.js'

export function endpoint(url: string) {
  try {
    const parsed = new URL(url)
    const origin = localOrigin.parse(parsed.origin)
    const path = pathName.parse(parsed.pathname)
    if (url !== origin && url !== origin + path) throw new Error()
    return { origin, path }
  } catch {
    throw new JsonFailure('TARGET')
  }
}

export function at(value: unknown, pointer: string): unknown {
  if (pointer === '') return value
  for (const part of pointer.slice(1).split('/')) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, part))
      return undefined
    value = (value as Record<string, unknown>)[part]
  }
  return value
}

export type Batch = { documents: unknown[]; total?: number }
async function page(url: URL, signal: AbortSignal, budget: { left: number }) {
  return new Promise<unknown>((resolve, reject) => {
    const fail = () => reject(new JsonFailure('RESPONSE'))
    const req = request(
      url,
      { agent: false, method: 'GET', signal, headers: { Accept: 'application/json' } },
      (res) => {
        res.on('error', fail)
        if (
          res.statusCode !== 200 ||
          !/^application\/json(?:\s*;\s*charset\s*=\s*"?utf-8"?)?$/i.test(
            res.headers['content-type'] ?? '',
          ) ||
          ['set-cookie', 'location', 'content-encoding', 'content-disposition', 'refresh'].some(
            (name) => res.headers[name] !== undefined,
          )
        ) {
          res.destroy()
          fail()
          return
        }
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          budget.left -= chunk.length
          if (size > 512 * 1024 || budget.left < 0) {
            res.destroy()
            fail()
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => {
          if (!res.complete) return fail()
          try {
            resolve(
              JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))),
            )
          } catch {
            fail()
          }
        })
      },
    )
    req.on('error', fail)
    req.end()
  })
}

// Page numbers are derived locally. Returned links and cursors never become URLs.
export async function readBatch(
  target: string,
  query: Record<string, string>,
  paging?: Paging,
): Promise<Batch> {
  const { origin, path } = endpoint(target)
  const documents: unknown[] = []
  const signal = AbortSignal.timeout(7500)
  const budget = { left: 2 * 1024 * 1024 }
  let count = 1
  let total: number | undefined
  for (let i = 1; i <= count; i++) {
    const url = new URL(origin + path)
    url.search = new URLSearchParams(query).toString()
    if (paging) {
      url.searchParams.set(paging.page, String(i))
      url.searchParams.set(paging.perPage, String(paging.size))
    }
    if (url.href.length > 8192) throw new JsonFailure('LIMIT')
    const doc = await page(url, signal, budget)
    if (paging) {
      const n = at(doc, paging.pages),
        size = at(doc, paging.total)
      if (
        typeof size !== 'number' ||
        !Number.isSafeInteger(size) ||
        size < 0 ||
        size > 100 ||
        typeof n !== 'number' ||
        !Number.isSafeInteger(n) ||
        n < 0 ||
        n > paging.maxPages ||
        (n !== Math.ceil(size / paging.size) && !(size === 0 && n === 1)) ||
        (i > 1 && (total !== size || count !== n))
      )
        throw new JsonFailure('PAGINATION')
      total = size
      count = n
    }
    documents.push(doc)
  }
  return { documents, total }
}
export function rows(batch: Batch, collection: string | undefined, paging?: Paging): unknown[] {
  if (collection === undefined) return batch.documents
  const result: unknown[] = []
  const keys = new Set<string>()
  for (const doc of batch.documents) {
    const items = at(doc, collection)
    if (!Array.isArray(items) || items.length > 100) throw new JsonFailure('COLLECTION')
    if (paging) {
      if (
        batch.total === undefined ||
        items.length !== Math.min(paging.size, batch.total - result.length)
      )
        throw new JsonFailure('PAGINATION')
      for (const row of items) {
        const key = at(row, paging.key)
        if (
          (typeof key !== 'string' || !key.trim() || key.length > 256) &&
          !Number.isSafeInteger(key)
        )
          throw new JsonFailure('PAGINATION')
        if (keys.has(String(key))) throw new JsonFailure('DUPLICATE')
        keys.add(String(key))
      }
    }
    result.push(...items)
  }
  return result
}
