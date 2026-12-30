import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { planner, schedule } from './planner.mjs'
import { launch } from '../dist/browser.js'
import { teachFlow } from '../dist/flow.js'
import { discoverPacks } from '../dist/toolpacks/index.js'
import { discoverPandoc } from '../dist/pandoc.js'
import { fromLocalTool, saveTool } from '../dist/capability.js'
import { withClient, call } from '../dist/client.js'
import assert from 'node:assert/strict'

export const examples = [
  { title: 'Intro to planning', owner: 'Intro to planning', track: 'research' },
  { title: 'Practical typography', owner: 'Taylor Lopez', track: 'design' },
]
export async function learnPlanner(app, dir) {
  const browser = await launch()
  try {
    const learned = await teachFlow(
      browser,
      { name: 'schedule', url: app.url, examples: 2, reload: true },
      (page, i) => schedule(page, examples[i]),
    )
    await saveTool(dir, learned)
    return learned
  } finally {
    await browser.close()
  }
}

export async function showcase() {
  const dir = await mkdtemp(join(tmpdir(), 'any2mcp-show-'))
  const app = await planner()
  try {
    const packs = await discoverPacks()
    const tools = [...packs.tools.map(fromLocalTool), ...(await discoverPandoc())]
    const names = tools.map((t) => t.name)
    for (const required of ['pandoc_gfm_to_plain', 'tr_squeeze_blanks', 'wc_words']) {
      if (!names.includes(required)) throw new Error('Missing verified operation ' + required)
    }
    for (const tool of tools) await saveTool(dir, tool)
    const action = await learnPlanner(app, dir)
    const policy = {
      allowOrigin: [app.url],
      allowWrite: ['schedule'],
      allowPack: ['tr', 'wc'],
      allowPandoc: true,
      workflow: ['examples/workflows/schedule-session.json'],
    }
    const result = await withClient(dir, policy, async (c) => {
      const list = await c.listTools()
      assert.deepEqual(
        list.tools.map((t) => t.name),
        ['schedule_session'],
      )
      const output = await call(c, 'schedule_session', {
        markdown: '## Designing **reliable tools**',
        speaker: 'Alice    Chen',
        track: 'systems',
      })
      assert.deepEqual(output, { confirmed: 'Designing reliable tools', words: '3' })
      return output
    })
    const rows = await app.read()
    assert.deepEqual(rows, [
      ...examples,
      { title: 'Designing reliable tools', owner: 'Alice Chen', track: 'systems' },
    ])
    assert.equal(app.state.posts, 3)
    return {
      verifiedLocalTools: tools.length,
      demonstrations: action.contract.demonstrations,
      browserSteps: action.contract.steps.length,
      exposedTools: ['schedule_session'],
      result,
      readBack: rows.at(-1),
    }
  } finally {
    app.close()
    await rm(dir, { recursive: true, force: true })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await showcase(), null, 2))
