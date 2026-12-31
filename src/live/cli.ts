import type { Command } from 'commander'
import { mkdir, mkdtemp, rm, writeFile, lstat } from 'node:fs/promises'
import { dirname, resolve, join } from 'node:path'
import { save } from '../generate/deploy.js'
import { publish } from '../publish.js'
import { call } from '../client.js'
import { desktopState, runAgent } from './agent.js'
import { connected, type Window } from './combine.js'
import { createLive, serveLive, type Grant } from './index.js'
import { localPort } from './agent-model.js'

type RunOptions = Grant & {
  pin: string
  endpoint: string
  model: string
  goal: string
  maxSteps: string
  out: string
  with?: string
  withPin?: string
  confirmShare?: boolean
  trace?: boolean
}
// Each window is read directly from its own MCP client, outside the model
// conversation. The second application needs a prefix only for like file types.
export async function readBack(stage: string, { client, kind }: Window, previous?: Window['kind']) {
  const prefix = kind === previous ? 'other-' : ''
  const final = await call(client, kind + '_read', {})
  if (kind === 'desktop') {
    if (!desktopState(final)) throw new Error('LIVE_READBACK')
    await save(join(stage, prefix + 'desktop.json'), final)
  } else if (kind === 'code') {
    if (typeof final.text !== 'string') throw new Error('LIVE_READBACK')
    await writeFile(join(stage, prefix + 'result.txt'), final.text, {
      flag: 'wx',
      mode: 0o600,
    })
  } else {
    const image = (await client.readResource({ uri: 'live://session/view' })).contents[0]
    if (
      !image ||
      !('blob' in image) ||
      typeof image.blob !== 'string' ||
      image.mimeType !== 'image/png'
    )
      throw new Error('LIVE_READBACK')
    await writeFile(join(stage, prefix + 'page.png'), Buffer.from(image.blob, 'base64'), {
      flag: 'wx',
      mode: 0o600,
    })
  }
  return final
}
export async function operate(bundle: string, o: RunOptions) {
  localPort(o.endpoint)
  const dest = resolve(o.out)
  if (
    await lstat(dest).catch((e) => {
      if (e.code !== 'ENOENT') throw e
      return null
    })
  )
    throw new Error('LIVE_DESTINATION_EXISTS')
  await mkdir(dirname(dest), { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(join(dirname(dest), '.any2mcp-live-run-'))
  try {
    const result = await connected(bundle, o, async (peer, first, second) => {
      const response = await runAgent(peer, {
        observeLivePages: true,
        model: o.model,
        endpoint: o.endpoint,
        goal: o.goal,
        maxSteps: Number(o.maxSteps),
        onEvent: o.trace ? (event) => console.error(JSON.stringify(event)) : undefined,
      })
      if (!response.steps.length && !response.initial) throw new Error('LIVE_AGENT_NO_CALLS')
      const final = await readBack(stage, first)
      const shared = second
        ? { withPin: o.withPin, other: await readBack(stage, second, first.kind) }
        : {}
      return { version: 1, pin: o.pin, model: o.model, goal: o.goal, ...response, final, ...shared }
    })
    await save(join(stage, 'session.json'), result)
    await publish(stage, dest)
    return result
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
export function liveCommands(program: Command) {
  const repeat = (value: string, values: string[]) => [...values, value]
  const base = (name: string) =>
    program
      .command(name)
      .option('--confirm-open', 'allow opening and inspecting the approved application session')
      .option('--confirm-edit', 'allow the approved editing actions during this session')
  for (const [family, argument, description] of [
    ['code', 'text-file', 'Generate an MCP server for a private live VS Code document.'],
    ['web', 'url-or-html', 'Generate an MCP server by learning a local task-list application.'],
    [
      'explore',
      'url-or-html',
      'Generate tools by trying visible controls in fresh offline copies of an approved local web app.',
    ],
    ['desktop', 'app', 'Generate tools for visible controls in an approved macOS application.'],
  ] as const) {
    const cmd = base('live-' + family + ' <' + argument + '>')
      .description(description)
      .requiredOption('--out <folder>', 'new MCP server bundle directory')
      .option(
        '--only <action>',
        'restrict exposed actions, retaining state readback (repeatable)',
        repeat,
        [],
      )
    if (family === 'desktop')
      cmd
        .option(
          '--allow-control <label>',
          'approve one visible control for editing with --confirm-edit (repeatable)',
          repeat,
          [],
        )
        .option(
          '--approve-visible <digest>',
          'approve the complete previewed set of visible controls instead of --allow-control',
        )
        .option(
          '--confirm-trials',
          'allow sample inputs and trials of approved controls in fresh app sessions without external effects',
        )
    if (family === 'web' || family === 'explore')
      cmd
        .option(
          '--confirm-store',
          'keep this local HTML application’s data in the generated service across connections',
        )
        .option('--visible', 'show the controlled Chrome window')
        .option(
          '--asset <relative-file>',
          'approved JS or CSS relative to the local HTML file (repeatable)',
          repeat,
          [],
        )
    if (family === 'explore')
      cmd.option(
        '--page <relative-file>',
        'approve an additional HTML file relative to the local entry directory (repeatable, up to 12)',
        repeat,
        [],
      )
    cmd.action(async (target, o) => {
      console.log(JSON.stringify(await createLive(family, target, o), null, 2))
    })
  }
  base('live-serve <bundle>')
    .description('Start one verified application session over MCP stdio.')
    .option('--read-only', 'allow reading and verified document navigation without editing tools')
    .option('--confirm-store', 'allow access to the service’s stored local application data')
    .requiredOption('--pin <digest>')
    .action(async (dir, o) => serveLive(dir, o.pin, o))
  base('live-agent <bundle>')
    .description('Let a local language model discover and call live MCP tools for a goal.')
    .option('--read-only', 'connect to stored applications without editing tools')
    .option('--confirm-store', 'allow access to stored local app data in the selected services')
    .requiredOption('--pin <digest>')
    .requiredOption('--goal <request>')
    .requiredOption('--endpoint <origin>', 'local llama-server origin, http://127.0.0.1:PORT')
    .requiredOption('--model <name>')
    .requiredOption('--out <folder>', 'new folder for the transcript and application result')
    .option('--with <bundle>', 'also connect a second live app in the same model conversation')
    .option('--with-pin <digest>', 'review pin of the second bundle')
    .option(
      '--confirm-share',
      'allow the local model to use observations across the two applications',
    )
    .option('--trace', 'print model actions and real application observations on stderr')
    .option('--max-steps <n>', 'maximum MCP actions, 1 to 32', '12')
    .action(async (dir, o) => {
      console.log(JSON.stringify(await operate(dir, o), null, 2))
    })
}
