import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { exhibitions } from './search/serve.mjs'
import { call, withClient } from '../dist/client.js'

const cli = async (...args) =>
  JSON.parse((await promisify(execFile)(process.execPath, ['dist/cli.js', ...args])).stdout)
export async function discoverDemo() {
  const site = await exhibitions()
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-discover-')).catch((e) => {
    site.close()
    throw e
  })
  try {
    const dir = join(root, 'tools')
    const workflow = join(root, 'museum-export.json')
    const profile = join(root, 'profile.json')
    const executable = resolve('node_modules/.bin/prettier')
    const help = join(root, 'help.txt')
    await writeFile(help, (await promisify(execFile)(executable, ['--help'])).stdout)
    const draft = await cli(
      'draft-filter',
      help,
      '--executable',
      executable,
      '--examples',
      'examples/filter/indent.json',
      '--out',
      profile,
    )
    assert.equal(draft.executed, false)
    assert.equal(draft.candidates, 4)
    // Approve only the exact options reviewed for this disposable demo.
    const proposed = JSON.parse(await readFile(profile, 'utf8'))
    const approved = JSON.parse(await readFile('examples/filter/prettier.json', 'utf8'))
    assert.equal(proposed.executable, executable)
    assert.equal(proposed.program, 'prettier')
    const byFlag = (a, b) => a.flag.localeCompare(b.flag)
    assert.deepEqual(proposed.options.sort(byFlag), approved.options.sort(byFlag))
    const tools = ['--tools', dir]
    const search = await cli(
      'learn-search',
      site.origin,
      '--name',
      'find_exhibitions',
      '--form',
      '展览检索',
      '--examples',
      'examples/search/queries.json',
      ...tools,
    )
    assert.equal(search.inputs[0].name, 'q')
    const learned = await cli(
      'learn-filter',
      profile,
      '--name',
      'format_collection',
      '--examples',
      'examples/filter/indent.json',
      '--confirm-filter',
      ...tools,
    )
    assert.equal(learned.candidates, draft.candidates)
    const flags = [
      ...tools,
      '--allow-origin',
      site.origin,
      '--allow-filter',
      profile,
      '--only',
      'find_exhibitions',
      '--only',
      'format_collection',
    ]
    await cli('suggest', 'examples/suggestions/exhibitions.json', '--out', workflow, ...flags)
    const graph = JSON.parse(await readFile(workflow, 'utf8'))
    assert.equal(graph.steps[1].args.text, 'find_exhibitions.rows')
    const examples = [
      ['星图', [{ column_1: '冬夜星图', column_2: '北馆' }]],
      [
        '展',
        [
          { column_1: '海岸拓印展', column_2: '南馆' },
          { column_1: '山谷风物展', column_2: '西馆' },
          { column_1: '玻璃器物展', column_2: '东馆' },
        ],
      ],
      ['未展出', []],
    ]
    const policy = {
      allowWrite: [],
      allowOrigin: [site.origin],
      allowFilter: [profile],
      only: ['find_exhibitions', 'format_collection'],
      workflow: [workflow],
    }
    await withClient(dir, policy, async (client) => {
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        ['museum_export'],
      )
      for (const [keyword, rows] of examples) {
        const value = await call(client, 'museum_export', { keyword })
        assert.equal(value.text, JSON.stringify(rows, null, 4) + '\n')
      }
    })
    return {
      tool: 'museum_export',
      from: graph.steps.map((s) => s.tool),
      chosen: learned.selected.map((s) => [s.flag, s.value]),
      matchedRows: examples.map((pair) => pair[1].length),
    }
  } finally {
    site.close()
    await rm(root, { force: true, recursive: true })
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(await discoverDemo(), null, 2))
