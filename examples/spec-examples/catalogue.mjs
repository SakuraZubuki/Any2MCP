import { readFile } from 'node:fs/promises'
import { catalogue as local } from '../spec/catalogue.mjs'
const read = async (file) => JSON.parse(await readFile(new URL(file, import.meta.url), 'utf8'))
export const document = await read('openapi.json')
export const samples = await read('samples.json')
export const candidates = ['museum_inventory', 'reserve_inventory']

export async function catalogue() {
  const museum = [
    ['Z12', '溪谷', 'H-30'],
    ['X17', '湖畔', 'H-10'],
    ['J64', '深海', 'H-40'],
    ['Y38', '林间', 'H-20'],
  ].map(([code, title, hall], i) => ({
    serial: i + 1,
    code,
    title,
    display: { hall, open: i % 2 === 0 },
  }))
  // All three operations have identical schemas and overlapping identifiers.
  // The archive is intentionally not among the approved operations.
  const reserve = museum.map((row) => ({ ...row, title: '副本' + row.title }))
  const archive = structuredClone(museum)
  const app = await local()
  const rows = new Map([
    ['/museum', museum],
    ['/reserve', reserve],
    ['/archive', archive],
  ])
  app.state.reply = (req, res) => {
    const data = rows.get(req.url)
    if (req.method !== 'GET' || !data) return res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
  }
  return { ...app, museum, reserve, archive, rows }
}
