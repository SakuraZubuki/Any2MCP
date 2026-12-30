import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { catalog as packs } from '../dist/toolpacks/catalog.js'
import { withClient, call } from '../dist/client.js'
import { examples } from './fixtures/pack-examples.mjs'
import { loadTools } from '../dist/capability.js'
import { authorizedTools } from '../dist/catalog.js'

const cli = async (...args) =>
  JSON.parse((await promisify(execFile)(process.execPath, ['dist/cli.js', ...args])).stdout)
test(
  'batch learning creates one offline kit and each granted tool works over stdio',
  { skip: process.platform === 'win32', timeout: 90000 },
  async (t) => {
    const tmp = await mkdtemp(join(tmpdir(), 'any2mcp-kit-'))
    t.after(() => rm(tmp, { recursive: true, force: true }))
    const dir = join(tmp, 'new', 'kit')
    const result = await cli('learn-kit', '--with-office', '--out', dir)
    const inventory = await cli('catalog', '--tools', dir)
    assert.deepEqual(result.providers, inventory.providers)
    assert.equal(result.total, inventory.total)
    assert.equal(
      result.office.checks.filter((c) => c.status === 'verified').length,
      inventory.providers.office ?? 0,
    )
    assert.equal(result.authorization, 'none')
    const tools = await loadTools(dir)
    assert.deepEqual(authorizedTools(tools, { allowOrigin: [], allowWrite: [] }), [])
    await assert.rejects(cli('learn-kit', '--out', dir), /OUTPUT_EXISTS/)
    assert.deepEqual(await readdir(join(tmp, 'new')), ['kit'])
    const policy = {
      allowOrigin: [],
      allowWrite: [],
      allowPandoc: true,
      allowOffice: true,
      allowPack: packs.map((p) => p.pack),
      allowHelp: ['jq', 'python_json'],
    }
    await withClient(dir, policy, async (c) => {
      const visible = (await c.listTools()).tools
      assert.deepEqual(visible.map((t) => t.name).sort(), tools.map((t) => t.name).sort())
      assert.ok(visible.length > 0)
      for (const { name, contract } of tools) {
        assert.ok(visible.find((t) => t.name === name).annotations.readOnlyHint)
        if (contract.provider === 'pack') {
          const [input, expected] = examples[name]
          const { text } = await call(c, name, input)
          if (typeof expected === 'string') assert.equal(text, expected, name)
          else assert.match(text, expected, name)
        } else if (contract.provider === 'office') {
          const result = await call(c, name, {
            text: contract.operation.startsWith('tsv_')
              ? 'Stock\tUnit\n0007\tCrate'
              : 'Stock report',
          })
          switch (contract.operation) {
            case 'text_statistics':
              assert.equal(result.characters, '12')
              break
            case 'text_to_html':
              assert.match(result.text, /Stock report/)
              break
            case 'tsv_to_csv':
              assert.equal(result.text, '"Stock","Unit"\n"0007","Crate"\n')
              break
            case 'tsv_to_html':
              assert.match(result.text, /<td>0007<\/td><td>Crate<\/td>/)
              break
            default:
              assert.fail(name)
          }
        } else if (contract.provider === 'pandoc') {
          const { text } = await call(c, name, {
            text: contract.from === 'html' ? '<b>New document</b>' : '**New document**',
          })
          assert.equal(text, 'New document')
        } else {
          assert.equal(contract.provider, 'help')
          const input = {
            text: contract.operation === 'unquote_text' ? '"苹果"' : '{"b":42,"a":"苹果"}',
          }
          if (contract.operation === 'indent') input.width = '4'
          const { text } = await call(c, name, input)
          if (contract.operation === 'unquote_text') assert.equal(text, '苹果')
          else if (contract.operation === 'quote_text') assert.equal(JSON.parse(text), input.text)
          else assert.deepEqual(JSON.parse(text), JSON.parse(input.text))
        }
      }
      t.diagnostic('Verified ' + visible.length + ' learned tools in one MCP process')
    })
  },
)
