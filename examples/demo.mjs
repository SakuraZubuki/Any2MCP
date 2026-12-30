import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { lab } from './lab.mjs'
import { launch, teach } from '../dist/browser.js'
import { fromOpenAPI } from '../dist/openapi.js'
import { saveTool } from '../dist/capability.js'
import { pipe, withClient } from '../dist/client.js'

export const document = JSON.parse(
  await readFile(new URL('./titles.openapi.json', import.meta.url), 'utf8'),
)
export const demonstration = 'Learn this once · 示范内容'
export async function learnedLab() {
  const apps = await lab()
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-'))
  const cleanup = async () => {
    apps.close()
    await rm(dir, { recursive: true, force: true })
  }
  try {
    const browser = await launch()
    try {
      const action = await teach(browser, { url: apps.notebook }, async (page) => {
        await page.getByLabel('New note title').fill(demonstration)
        await page.getByRole('button', { name: 'Save note' }).click()
      })
      await saveTool(dir, action)
    } finally {
      await browser.close()
    }
    for (const tool of fromOpenAPI(document, apps.titles)) await saveTool(dir, tool)
    return {
      apps,
      dir,
      cleanup,
      policy: { allowOrigin: [apps.titles, apps.notebook], allowWrite: ['save_note'] },
    }
  } catch (e) {
    await cleanup()
    throw e
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { apps, dir, policy, cleanup } = await learnedLab()
  try {
    console.log('1. Learned save_note from a live form submission and make_title from OpenAPI.')
    await withClient(dir, policy, async (client) => {
      console.log('2. MCP tools:', (await client.listTools()).tools.map((t) => t.name).join(', '))
      const result = await pipe(client, 'make_title.title', 'save_note.title', {
        topic: '分布式系统',
      })
      console.log('3. Tool result:', result)
    })
    const saved = await apps.read()
    assert.deepEqual(
      saved.map((note) => note.title),
      [demonstration, 'Reading · 分布式系统'],
    )
    console.log('4. Independently read back the demonstration and exactly one new note. PASS')
  } finally {
    await cleanup()
  }
}
