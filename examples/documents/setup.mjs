import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Command } from 'commander'
import { commands } from '../walkthrough/support.mjs'
import { ask } from '../live/ask.mjs'

const repo = fileURLToPath(new URL('../../', import.meta.url))

export async function setup() {
  const opts = new Command()
    .requiredOption('--out <folder>', 'new directory for services and recordings')
    .requiredOption('--endpoint <origin>', 'local model endpoint')
    .option('--model <name>', 'model alias', 'local-operator')
    .option('--quick <folder>', 'QuickNotes files', join(repo, '.any2mcp/persistence/pages'))
    .option('--scribble <folder>', 'Scribble files', join(repo, '.any2mcp/documents/scribble'))
    .option('--installed')
    .option('--visible')
    .parse()
    .opts()
  const cli = opts.installed
    ? resolve('node_modules/any2mcp/dist/cli.js')
    : join(repo, 'dist/cli.js')
  const root = resolve(opts.out)
  const { run, read, save } = commands(root, opts.installed)
  const grants = ['--confirm-open', '--confirm-store']
  const opener = 'web_open_document'
  const apps = {}
  for (const [key, folder] of [
    ['quick', 'persistence'],
    ['scribble', 'documents'],
  ]) {
    execFileSync(process.execPath, [
      join(repo, 'examples', folder, 'fetch.mjs'),
      '--out',
      opts[key],
      '--verify',
    ])
  }
  await mkdir(dirname(root), { recursive: true, mode: 0o700 })
  await mkdir(root, { mode: 0o700 })
  for (const key of ['quick', 'scribble']) {
    const folder = key + '-service'
    const report = await run(
      'live-explore',
      resolve(opts[key], 'index.html'),
      ...(key === 'quick' ? [] : ['--asset', 'style.css', '--asset', 'script.js']),
      ...grants,
      '--confirm-edit',
      ...(opts.visible ? ['--visible'] : []),
      '--out',
      folder,
    )
    assert.ok(report.store && report.actions.includes(opener))
    assert.equal(report.identity.documents.trials.length, 2)
    console.log('生成服务', key, report.actions.join(' · '))
    apps[key] = { folder, pin: report.pin, report }
  }

  async function operate(mode, [key, goal, other], readOnly = false) {
    const app = apps[key]
    console.log('任务', mode, goal)
    await ask(
      cli,
      [
        app.folder,
        '--pin',
        app.pin,
        ...grants,
        readOnly ? '--read-only' : '--confirm-edit',
        ...(other
          ? ['--with', apps[other].folder, '--with-pin', apps[other].pin, '--confirm-share']
          : []),
        '--endpoint',
        opts.endpoint,
        '--model',
        opts.model,
        '--goal',
        goal,
        '--max-steps',
        '14',
        '--out',
        mode,
      ],
      root,
    )
    const session = await read(mode + '/session.json')
    console.log('模型回答', session.answer)
    return session
  }
  return { opts, cli, root, save, grants, apps, opener, operate }
}
