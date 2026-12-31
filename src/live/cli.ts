import type { Command } from 'commander'
import { mkdir, mkdtemp, rm, writeFile, lstat } from 'node:fs/promises'
import { dirname, resolve, join } from 'node:path'
import { save } from '../generate/deploy.js'
import { publish } from '../publish.js'
import { call } from '../client.js'
import { runAgent } from './agent.js'
import { connected } from './combine.js'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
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
      if (!response.steps.length) throw new Error('LIVE_AGENT_NO_CALLS')
      async function readBack({ client, code }: { client: Client; code: boolean }, prefix = '') {
        const final = await call(client, code ? 'code_read' : 'web_read', {})
        if (code) {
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
      const final = await readBack(first)
      const shared = second
        ? {
            withPin: o.withPin,
            other: await readBack(second, second.code === first.code ? 'other-' : ''),
          }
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
      .option(
        '--confirm-open',
        'allow inspection and isolated execution of the approved application',
      )
      .option('--confirm-edit', 'allow the client to modify the isolated copy during its session')
  for (const family of ['code', 'web', 'explore'] as const) {
    const cmd = base(
      family === 'code' ? 'live-code <text-file>' : 'live-' + family + ' <url-or-html>',
    )
      .description(
        family === 'code'
          ? 'Generate an MCP server for a private live VS Code document.'
          : family === 'explore'
            ? 'Generate tools by trying visible controls in fresh offline copies of an approved local web app.'
            : 'Generate an MCP server by learning a local task-list application.',
      )
      .requiredOption('--out <folder>', 'new MCP server bundle directory')
      .option(
        '--only <action>',
        'restrict exposed actions, retaining state readback (repeatable)',
        repeat,
        [],
      )
    if (family !== 'code')
      cmd
        .option('--visible', 'show the controlled Chrome window')
        .option(
          '--asset <relative-file>',
          'approved JS or CSS relative to the local HTML file (repeatable)',
          repeat,
          [],
        )
    cmd.action(async (target, o) => {
      console.log(JSON.stringify(await createLive(family, target, o), null, 2))
    })
  }
  base('live-serve <bundle>')
    .description('Start one verified application session over MCP stdio.')
    .requiredOption('--pin <digest>')
    .action(async (dir, o) => serveLive(dir, o.pin, o))
  base('live-agent <bundle>')
    .description('Let a local language model discover and call live MCP tools for a goal.')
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
