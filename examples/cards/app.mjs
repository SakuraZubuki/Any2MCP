import { pathToFileURL } from 'node:url'
import { foundry } from '../site/app.mjs'

export const stock = `<section>
<h2>Inventory</h2>
<article>
  <h3>Cabinet A</h3>
  <dl>
    <dt>SKU</dt><dd><code>IN-03</code></dd>
    <dt>Item</dt><dd><a href="/details">Indigo ink</a></dd>
    <dt>Available</dt><dd>24</dd>
  </dl>
</article>
<article>
  <h3>Cabinet B</h3>
  <dl>
    <dt>SKU</dt><dd><code>BR-41</code></dd>
    <dt>Item</dt><dd>Flat brush</dd>
    <dt>Available</dt><dd>17</dd>
  </dl>
</article>
<article hidden><dl>
  <dt>SKU</dt><dd>IN-03</dd><dt>Item</dt><dd>Retired stock</dd><dt>Available</dt><dd>0</dd>
</dl></article>
</section>`

export const archive = `<table>
  <caption>Inventory</caption>
  <tr><th>SKU</th><th>Item</th><th>Available</th></tr>
  <tr><td>IN-03</td><td>Indigo ink</td><td>10</td></tr>
  <tr><td>BR-41</td><td>Flat brush</td><td>12</td></tr>
</table>`

const events = `<!doctype html><meta charset="utf-8">
<main><h1>周末工坊</h1>
  <article>
    <dl>
      <div><dt>活动编号</dt><dd>W-15</dd></div>
      <div><dt>主题</dt><dd>木刻版画</dd></div>
      <div><dt>开场</dt><dd><time>10:30</time></dd></div>
    </dl>
  </article>
  <article>
    <dl>
      <div><dt>活动编号</dt><dd>W-23</dd></div>
      <div><dt>主题</dt><dd>蓝染</dd></div>
      <div><dt>开场</dt><dd><time>14:00</time></dd></div>
    </dl>
  </article>
</main>`

export async function studio() {
  const app = await foundry()
  for (const path of Object.keys(app.pages)) delete app.pages[path]
  app.pages['/'] = `<!doctype html><meta charset="utf-8"><h1>Studio</h1>
    ${stock}
    <h2>Last month</h2>
    ${archive}
    <a href="/events">Workshops</a><script>fetch('/script-ran')</script>`
  app.pages['/events'] = events
  return app
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { origin } = await studio()
  console.log(
    `node dist/cli.js learn-site ${origin} ${origin}/events --prefix studio --confirm-read --tools .any2mcp/studio`,
  )
  console.log(`node dist/cli.js list --allow-origin ${origin} --tools .any2mcp/studio`)
}
