import type { Command } from 'commander'
import { mkdir, mkdtemp, rm, writeFile, lstat } from 'node:fs/promises'
import { dirname, resolve, join } from 'node:path'
import { save } from '../generate/deploy.js'
import { publish } from '../publish.js'
import { call } from '../client.js'
import { pipeEditors } from './agent-pipe.js'
import { textInput } from './desktop-text.js'
import { agentPort, desktopState, runAgent } from './agent.js'
import { connected, type Window } from './combine.js'
import {
  composeDesktop,
  createLive,
  reviewDesktop,
  reviewNative,
  serveLive,
  type Grant,
} from './index.js'
import { analyzeLinux } from './linux.js'
import { analyzeApplication } from './application.js'
import { hash } from './local.js'
import { record } from './agent-model.js'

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
  pipeText?: string
  pipeResult?: boolean
  trace?: boolean
}
// Each window is read directly from its own MCP client, outside the model
// conversation. The second application needs a prefix only for like file types.
export async function readBack(
  stage: string,
  { client, kind, textResult, taskResult }: Window,
  previous?: Window['kind'],
) {
  const prefix = kind === previous ? 'other-' : ''
  const final = await call(client, kind + '_read', {})
  if (kind === 'native') {
    if (!Array.isArray(final.artifacts)) throw Error('LIVE_READBACK')
    for (const artifact of final.artifacts) {
      if (
        !record(artifact) ||
        typeof artifact.extension !== 'string' ||
        !['docx', 'odt', 'pdf', 'ods', 'xlsx'].includes(artifact.extension) ||
        artifact.uri !== 'live://session/export/' + artifact.extension
      )
        throw Error('LIVE_READBACK')
      const { contents } = await client.readResource({ uri: artifact.uri as string })
      const part = contents[0]
      if (
        contents.length !== 1 ||
        !part ||
        part.uri !== artifact.uri ||
        part.mimeType !== artifact.mediaType ||
        !('blob' in part) ||
        typeof part.blob !== 'string'
      )
        throw Error('LIVE_READBACK')
      const bytes = Buffer.from(part.blob, 'base64')
      if (!bytes.length || bytes.length !== artifact.bytes || hash(bytes) !== artifact.sha256)
        throw Error('LIVE_READBACK')
      await writeFile(join(stage, prefix + 'result.' + artifact.extension), bytes, {
        flag: 'wx',
        mode: 0o600,
      })
    }
    await save(join(stage, prefix + 'native.json'), final)
  } else if (kind === 'desktop') {
    if (!desktopState(final)) throw new Error('LIVE_READBACK')
    if ((textResult || taskResult) && final.text !== '' && final.document === undefined)
      throw Error('LIVE_READBACK')
    if ((textResult || taskResult) && final.document !== undefined) {
      const uri = 'live://session/export/txt'
      if (
        !record(final.document) ||
        final.document.uri !== uri ||
        typeof final.text !== 'string' ||
        final.document.sha256 !== hash(final.text) ||
        final.document.bytes !== Buffer.byteLength(final.text) ||
        !Array.isArray(final.controls) ||
        !final.controls
          .slice(1)
          .every(
            (c) =>
              record(c) &&
              c.kind === 'operation' &&
              typeof c.tool === 'string' &&
              c.value === undefined,
          ) ||
        !record(final.controls[0]) ||
        final.controls[0].kind !== (taskResult ? 'result' : 'multiline') ||
        final.controls[0].value !== final.text
      )
        throw Error('LIVE_READBACK')
      const { contents } = await client.readResource({ uri })
      const part = contents[0]
      if (
        contents.length !== 1 ||
        part?.uri !== uri ||
        part.mimeType !== 'text/plain' ||
        !('blob' in part) ||
        part.blob !== Buffer.from(final.text).toString('base64')
      )
        throw Error('LIVE_READBACK')
      await writeFile(join(stage, prefix + 'desktop.txt'), final.text, { flag: 'wx', mode: 0o600 })
    }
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
  const options = {
    observeLivePages: true,
    model: o.model,
    endpoint: o.endpoint,
    goal: o.goal,
    maxSteps: Number(o.maxSteps),
    onEvent: o.trace ? (event: unknown) => console.error(JSON.stringify(event)) : undefined,
  }
  const port = agentPort(options)
  const piping = o.pipeText !== undefined || o.pipeResult
  if (
    piping &&
    (!o.with ||
      !o.withPin ||
      !o.confirmShare ||
      !o.confirmEdit ||
      !o.confirmOpen ||
      o.readOnly ||
      options.maxSteps < 2 ||
      (o.pipeResult
        ? o.pipeText !== undefined
        : !textInput.safeParse({ value: o.pipeText }).success))
  )
    throw Error('LIVE_PIPE_SCOPE')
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
      const info = { version: 1, pin: o.pin, model: o.model, goal: o.goal }
      if (piping) {
        if (!second) throw Error('LIVE_PIPE_SCOPE')
        const source = o.pipeResult ? { pipeResult: true as const } : { value: o.pipeText! }
        const response = await pipeEditors(
          peer,
          { ...options, port, ...source, targetTask: second.taskResult },
          (which) =>
            which === 'first' ? readBack(stage, first) : readBack(stage, second, first.kind),
        )
        return { ...info, withPin: o.withPin, ...response }
      }
      const response = await runAgent(peer, options)
      if (!response.steps.length && !response.initial) throw new Error('LIVE_AGENT_NO_CALLS')
      const final = await readBack(stage, first)
      const shared = second
        ? { withPin: o.withPin, other: await readBack(stage, second, first.kind) }
        : {}
      return { ...info, ...response, final, ...shared }
    })
    await save(join(stage, 'session.json'), result)
    await publish(stage, dest)
    return result
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}
export function liveCommands(program: Command, intro = false) {
  const repeat = (value: string, values: string[] = []) => [...values, value]
  const base = (name: string) =>
    program
      .command(name)
      .option('--confirm-open', 'allow opening and inspecting the approved application session')
      .option('--confirm-edit', 'allow the approved editing actions during this session')
  const imageHelp =
    'authorize a trusted, installed Linux desktop image by full sha256 ID (no pull or host mounts)'
  base('analyze <app>')
    .option('--linux-image <id>', imageHelp)
    .description(
      'Inspect a macOS application or Linux desktop executable offline. Use --out to verify supported native macOS interfaces.',
    )
    .option('--out <folder>', 'new native MCP service directory')
    .option('--expect <digest>', 'require the sourceDigest from an earlier offline inspection')
    .option('--confirm-trials', 'allow isolated interface checks on synthetic input')
    .option(
      '--only <action>',
      'limit trials and tools to one named action (repeatable)',
      repeat,
      [],
    )
    .action(async (target, o) => {
      if (
        !o.out &&
        (o.expect !== undefined ||
          o.confirmOpen ||
          o.confirmTrials ||
          o.confirmEdit ||
          o.only.length)
      )
        throw Error('LIVE_NATIVE_OUT')
      if (
        o.linuxImage !== undefined ||
        (process.platform === 'linux' && !target.endsWith('.app'))
      ) {
        if (o.out) throw Error('DESKTOP_USE_LIVE_DESKTOP')
        console.log(JSON.stringify(await analyzeLinux(target, o.linuxImage), null, 2))
        return
      }
      const result = o.out
        ? await createLive('native', target, o)
        : await analyzeApplication(target)
      console.log(JSON.stringify(result, null, 2))
    })
  if (intro) return
  base('review-desktop <bundle>')
    .description(
      'Preview text, settings or suggested desktop tools on a new version. Retest approved paths and publish only unchanged tools.',
    )
    .requiredOption('--app <app>', 'trusted macOS app or Linux executable to review')
    .requiredOption('--pin <digest>', 'pin of the previous desktop service')
    .option('--linux-image <id>', imageHelp)
    .option('--approve-visible <digest>', 'bind the previous pin and the current review preview')
    .option(
      '--rebind <operation=menu>',
      'text services only: preview a renamed final menu command in its original branch and approve the new mapping',
      repeat,
    )
    .option(
      '--only <name>',
      'limit retesting to a previously learned operation (repeatable)',
      repeat,
    )
    .option('--confirm-trials', 'allow repeated trials in fresh, disposable application sessions')
    .option('--out <folder>', 'new service directory for retained operations')
    .action(async (bundle, o) => {
      console.log(JSON.stringify(await reviewDesktop(bundle, o.app, o), null, 2))
    })
  base('review-native <bundle>')
    .description(
      'Retest previously approved actions on an explicit application. Optionally publish only unchanged actions to a new service.',
    )
    .requiredOption('--app <app>', 'trusted macOS app to inspect and retest')
    .requiredOption('--pin <digest>', 'review pin of the previous service')
    .option('--confirm-trials', 'allow isolated interface checks on synthetic input')
    .option(
      '--expect <digest>',
      'reviewed sourceDigest, required to publish from a changed installation',
    )
    .option('--out <folder>', 'new service directory. By default only report differences')
    .action(async (bundle, o) => {
      console.log(JSON.stringify(await reviewNative(bundle, o.app, o), null, 2))
    })
  for (const [family, argument, description] of [
    ['code', 'text-file', 'Generate an MCP server for a private live VS Code document.'],
    ['web', 'url-or-html', 'Generate an MCP server by learning a local task-list application.'],
    [
      'explore',
      'url-or-html',
      'Generate tools by trying visible controls in fresh offline copies of an approved local web app.',
    ],
    [
      'desktop',
      'app',
      'Generate tools from an approved macOS .app or Linux /usr/bin application in a fresh desktop session.',
    ],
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
        .option('--linux-image <id>', imageHelp)
        .option(
          '--auto',
          'preview desktop operations or field probes without a model. Reads menu headings and at most one editing branch. Never grants edits',
        )
        .option('--auto-document', 'preview one blank document without reading menus')
        .option(
          '--approve-document <digest>',
          'approve the guarded --auto-document preview and two repeated single-line and multiline trials',
        )
        .option(
          '--allow-control <label>',
          'approve one visible control for editing with --confirm-edit (repeatable)',
          repeat,
          [],
        )
        .option(
          '--approve-visible <digest>',
          'pin the reviewed window and optionally restrict approval with --allow-tool',
        )
        .option(
          '--allow-tool <name>',
          'select an exact previewed desktop tool with --approve-visible (repeatable)',
          repeat,
          [],
        )
        .option(
          '--suggest <goal>',
          'read-only preview of up to four tasks in one desktop service (repeatable). Requires --endpoint and --model',
          repeat,
        )
        .option(
          '--discover-choice',
          'preview one exclusive option group and any paired numeric controls',
        )
        .option(
          '--approve-choice <digest>',
          'test the reviewed options and any paired controls with --discover-choice, --confirm-edit and --confirm-trials',
        )
        .option(
          '--discover-stepper',
          'preview a pair of increment and decrement buttons and a single numeric readout',
        )
        .option(
          '--approve-stepper <digest>',
          'test both directions with --discover-stepper, --confirm-edit and --confirm-trials',
        )
        .option(
          '--discover-settings',
          'preview bounded numeric fields and stateful switches for reversible trials',
        )
        .option(
          '--approve-settings <digest>',
          'test only the reviewed settings, with --discover-settings, --confirm-edit and --confirm-trials',
        )
        .option(
          '--discover-fields',
          'preview synthetic samples for discovering which desktop fields affect one another',
        )
        .option(
          '--approve-fields <digest>',
          'probe the reviewed fields and suggest forms. Requires --discover-fields, --confirm-edit and --confirm-trials',
        )
        .option(
          '--apply-suggestions <report>',
          'trial the reviewed tasks from the read-only preview report.json',
        )
        .option(
          '--approve-suggestions <digest>',
          'approve the exact preview with --apply-suggestions, --confirm-edit and --confirm-trials',
        )
        .option(
          '--suggest-form <goal>',
          'read-only preview of form inputs, an optional button and a separate result field. Requires --endpoint and --model',
        )
        .option(
          '--discover-form <result>',
          'read the named result while testing 1 to 3 --allow-tool inputs and an optional final button in order. Requires --approve-visible, --confirm-edit and --confirm-trials',
        )
        .option(
          '--suggest-effects <goal>',
          'read-only preview using a local model to suggest a field and commands from visible labels and at most one menu. Requires --endpoint and --model',
        )
        .option(
          '--endpoint <origin>',
          'local llama-server origin for suggestions, http://127.0.0.1:PORT',
        )
        .option('--model <name>', 'local model for --suggest, --suggest-form or --suggest-effects')
        .option(
          '--discover-effects',
          'test one approved empty text field or bounded integer control with 1 to 5 repeatable menu items or buttons. Requires --approve-visible, --allow-tool, --confirm-edit and --confirm-trials',
        )
        .option(
          '--discover-operations',
          'propose a group of desktop controls and test reusable operations with synthetic inputs. No example file is required',
        )
        .option(
          '--approve-operations <digest>',
          'approve only the reviewed operation proposal. Requires --discover-operations, --confirm-edit and --confirm-trials',
        )
        .option(
          '--discover-task <json>',
          'preview suggested controls from examples or try combinations of approved controls in disposable sessions. Trials may put any input in any selected field',
        )
        .option(
          '--approve-task <digest>',
          'approve the reviewed --discover-task proposal, including its controls and final button. Requires --confirm-edit and --confirm-trials',
        )
        .option(
          '--learn-task <json>',
          'learn one parameterized operation from approved demonstration steps and held-out results in disposable sessions',
        )
        .option(
          '--discover-text',
          'discover verified text operations in fresh app sessions by recombining an approved blank editor and up to six menu items; trials can repeat commands',
        )
        .option(
          '--learn-text',
          'learn a verified text transformation from an approved empty document and ordered menu actions; expose only that transformation, readback and UTF-8 output',
        )
        .option('--menus', 'list application menu headings without inspecting menu contents')
        .option(
          '--menu <heading>',
          'inspect a specific application menu (repeatable). Invoking leaves requires named tool approval and trials',
          repeat,
          [],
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
  const otherImageHelp =
    'authorize the second desktop service when it uses a different installed Linux image'
  base('compose-desktop <bundle>')
    .option('--with-linux-image <id>', otherImageHelp)
    .description(
      'Compose two pinned desktop services. Preview from local evidence without opening applications.',
    )
    .requiredOption('--pin <digest>')
    .requiredOption('--with <bundle>', 'second service, a verified task or editor')
    .requiredOption('--with-pin <digest>')
    .option(
      '--discover-state',
      'derive two trials from verified setters and a blank document instead of recordings',
    )
    .option(
      '--discover-result',
      'list transfers to a blank document or verified editor transformation. Approve one exact route',
    )
    .option('--demo <folder>', 'live-agent state-to-document, --pipe-result or --pipe-text output')
    .option(
      '--check <folder>',
      'a second session with different results. Unchanged settings may retain their initial values',
    )
    .option('--linux-image <id>', imageHelp)
    .option('--approve-plan <digest>', 'approve the exact preview including both trials')
    .option('--confirm-share', 'allow the verified result to pass between the two windows')
    .option('--confirm-trials', 'replay both examples in disposable sessions before publication')
    .option('--out <folder>', 'new service directory, only for the approved run')
    .action(async (bundle, o) => {
      console.log(JSON.stringify(await composeDesktop(bundle, o), null, 2))
    })
  base('live-serve <bundle>')
    .option('--with-linux-image <id>', otherImageHelp)
    .option(
      '--confirm-share',
      'allow a composed service to pass the verified result between its two applications',
    )
    .option('--linux-image <id>', imageHelp)
    .description('Start one verified application session over MCP stdio.')
    .option('--read-only', 'allow reading and verified document navigation without editing tools')
    .option('--confirm-store', 'allow access to the service’s stored local application data')
    .requiredOption('--pin <digest>')
    .action(async (dir, o) => serveLive(dir, o.pin, o))
  base('live-agent <bundle>')
    .option('--with-linux-image <id>', otherImageHelp)
    .option('--linux-image <id>', imageHelp)
    .description('Let a local language model discover and call live MCP tools for a goal.')
    .option('--read-only', 'connect to stored applications without editing tools')
    .option('--confirm-store', 'allow access to stored local app data in the selected services')
    .requiredOption('--pin <digest>')
    .requiredOption('--goal <request>')
    .requiredOption('--endpoint <origin>', 'local llama-server origin, http://127.0.0.1:PORT')
    .requiredOption('--model <name>')
    .requiredOption('--out <folder>', 'new folder for the transcript and application result')
    .option(
      '--pipe-result',
      'plan one learned desktop task and bind the checked result to an input of the second task or editor',
    )
    .option(
      '--pipe-text <text>',
      'apply one learned editor operation and pass the checked text to a second editor or task',
    )
    .option('--with <bundle>', 'also connect a second live app in the same model conversation')
    .option('--with-pin <digest>', 'review pin of the second bundle')
    .option(
      '--confirm-share',
      'allow two applications to share data in a composed service or model session',
    )
    .option('--trace', 'print model actions and real application observations on stderr')
    .option('--max-steps <n>', 'maximum MCP actions, 1 to 32', '12')
    .action(async (dir, o) => {
      console.log(JSON.stringify(await operate(dir, o), null, 2))
    })
}
