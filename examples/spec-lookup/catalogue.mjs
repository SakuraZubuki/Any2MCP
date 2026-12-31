import { catalogue } from '../spec/catalogue.mjs'

// Public synthetic collections for the two offline OpenAPI documents.
// Neither endpoint understands an item key. The MCP adapter does the join.
export async function collections() {
  const app = await catalogue()
  const recent = ['River light', 'Cloud study', 'Summer'].map((title, i) => ({
    title,
    gallery: { name: 'East', level: i + 1 },
    on_view: i !== 2,
  }))
  const floors = ['陶艺厅', '绘画厅', '雕塑厅'].map((wing, i) => ({ level: i + 1, wing }))
  app.state.reply = (req, res) => {
    if (req.method !== 'GET') return res.writeHead(405).end()
    const match = /^\/recent\?limit=([123])$/.exec(req.url)
    const data = match
      ? recent.slice(0, Number(match[1]))
      : req.url === '/floors'
        ? floors
        : undefined
    if (!data) return res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
  }
  return { ...app, recent, floors }
}
