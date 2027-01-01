#!/usr/bin/env node
import { fileURLToPath } from 'node:url'
import { Command } from 'commander'
import { z } from 'zod'
import { VERSION } from './version.js'

const program = new Command()
  .name('any2mcp')
  .version(VERSION)
  .description('Create and verify MCP tools for supported local applications and workflows.')
  .option('--help-all', 'list all commands, including experimental tools and compatibility entries')
  .on('option:help-all', () => program.help())

program.command(
  'connect <app-or-entry>',
  'Interactively try a desktop application or local web page.',
  { executableFile: fileURLToPath(new URL('../examples/live/connect.mjs', import.meta.url)) },
)

// Load only the command families needed by the current client. In particular,
// a generated App Kit server does not need to register the research catalog.
const [first, second] = process.argv.slice(2)
const target = first === 'help' ? second : first
const intro = target === undefined || target === '-h' || target === '--help'
const all = target === '--help-all'
if (intro || all || target === 'app-kit') {
  const { appKitCommands } = await import('./app-kit/index.js')
  appKitCommands(program)
}
if (!['connect', 'app-kit', '-V', '--version'].includes(target ?? '')) {
  const { liveCommands } = await import('./live/cli.js')
  liveCommands(program, intro)
  if (!intro && (all || !program.commands.some((cmd) => cmd.name() === target))) {
    const { catalogCommands } = await import('./catalog-cli.js')
    for (const command of catalogCommands) program.addCommand(command)
  }
}

program.parseAsync().catch((e: unknown) => {
  const message =
    e instanceof SyntaxError
      ? 'Invalid JSON. Check the supplied document or arguments.'
      : e instanceof z.ZodError
        ? e.issues.map((i) => i.path.join('.') + ' ' + i.message).join('\n')
        : e instanceof Error
          ? e.message
          : 'Command failed'
  console.error(message)
  process.exitCode = 1
})
