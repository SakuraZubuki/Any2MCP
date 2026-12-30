#!/usr/bin/env node
import { resolve } from 'node:path'
import { Command } from 'commander'
import { readFile } from 'node:fs/promises'
import { z } from 'zod'
import { loadTools, saveTool } from './capability.js'
import { fromOpenAPI } from './openapi.js'
import { discoverPandoc } from './pandoc.js'
import { launch, teach } from './browser.js'
import { createServer, serve } from './server.js'
import { call, pipe, withClient, transportOptions } from './client.js'

const program = new Command()
  .name('any2mcp')
  .version('0.1.0')
  .description('Learn, inspect and operate local software capabilities over MCP.')
const cmd = (name: string) =>
  program.command(name).option('--tools <directory>', 'manifest directory', '.any2mcp')
const add = (item: string, prior: string[]) => [...prior, item]
const runtime = (name: string) =>
  cmd(name)
    .option('--allow-pandoc', 'enable the local Pandoc text provider')
    .option('--allow-origin <origin>', 'allow one exact loopback origin (repeatable)', add, [])
    .option('--allow-write <name>', 'enable one learned write tool (repeatable)', add, [])
cmd('learn-pandoc')
  .description('Discover and verify installed Pandoc text conversions.')
  .action(async (o) => {
    const tools = await discoverPandoc()
    for (const tool of tools) console.log(await saveTool(o.tools, tool))
  })
cmd('teach <url>')
  .description('Demonstrate a real same-page submission in a clean browser.')
  .option('--name <name>', 'override the generated tool name')
  .option('--match <field>', 'output must show this submitted field')
  .requiredOption('--confirm-write', 'I authorize one real demonstration on this test app')
  .action(async (url, o) => {
    const browser = await launch(false)
    try {
      console.log(
        await saveTool(
          o.tools,
          await teach(browser, { url, name: o.name, match: o.match, directory: o.tools }),
        ),
      )
    } finally {
      await browser.close()
    }
  })
cmd('import <file>')
  .description('Learn documented GET operations from a local OpenAPI 3.1 JSON document.')
  .requiredOption('--origin <origin>')
  .action(async (file, o) => {
    const tools = fromOpenAPI(JSON.parse(await readFile(file, 'utf8')), o.origin)
    for (const tool of tools) console.log(await saveTool(o.tools, tool))
  })
cmd('inspect')
  .description('Validate declarations and show the evidence and contracts.')
  .action(async (o) => console.log(JSON.stringify(await loadTools(o.tools), null, 2)))
runtime('config')
  .description('Generate a local MCP client configuration with absolute paths.')
  .action(async (o) => {
    const { server } = createServer(await loadTools(o.tools), o)
    await server.close()
    console.log(
      JSON.stringify({ mcpServers: { any2mcp: transportOptions(resolve(o.tools), o) } }, null, 2),
    )
  })
runtime('serve')
  .description('Serve approved tools over stdio.')
  .action((o) => serve(o.tools, o))
runtime('list')
  .description('List tools as seen by an MCP client.')
  .action(async (o) =>
    console.log(JSON.stringify(await withClient(o.tools, o, (c) => c.listTools()), null, 2)),
  )
runtime('call <name> <json>')
  .description('Call one tool over MCP.')
  .action(async (name, json, o) =>
    console.log(
      JSON.stringify(await withClient(o.tools, o, (c) => call(c, name, JSON.parse(json))), null, 2),
    ),
  )
runtime('pipe <from> <to> <json>')
  .description('Pass a single string field between tools, e.g. lookup.title save.title.')
  .action(async (from, to, json, o) =>
    console.log(
      JSON.stringify(
        await withClient(o.tools, o, (c) => pipe(c, from, to, JSON.parse(json))),
        null,
        2,
      ),
    ),
  )
program.parseAsync().catch((e: unknown) => {
  const message =
    e instanceof z.ZodError
      ? e.issues.map((i) => i.path.join('.') + ' ' + i.message).join('\n')
      : e instanceof Error
        ? e.message
        : 'Command failed'
  console.error(message)
  process.exitCode = 1
})
