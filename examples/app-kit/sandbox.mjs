// Stream only the application and production dependencies to a disposable
// Docker container. No checkout, personal MPD socket or account is mounted.
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { once } from 'node:events'
import { createInterface } from 'node:readline'

export async function sandbox(image, mode, out) {
  assert.match(image, /^sha256:[a-f0-9]{64}$/)
  assert.equal(Boolean(out), ['studio', 'calendar-studio'].includes(mode))
  if (out) {
    await mkdir(dirname(out), { recursive: true, mode: 0o700 })
    await mkdir(out, { mode: 0o700 })
  }
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const { packages } = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'))
  const production = Object.keys(packages).filter(
    (p) =>
      /^node_modules\/(?:@[\w.-]+\/)?[\w.-]+$/.test(p) && !packages[p].dev && !packages[p].optional,
  )
  const archive = spawn(
    'tar',
    [
      '--no-xattrs',
      '-cf',
      '-',
      'package.json',
      'dist',
      'examples/app-kit/demo.mjs',
      'examples/app-kit/media.mjs',
      'examples/app-kit/library.mjs',
      'examples/app-kit/tasks.mjs',
      'examples/app-kit/calendar.mjs',
      ...production,
    ],
    {
      cwd: root,
      env: { ...process.env, COPYFILE_DISABLE: '1' },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  )
  // No checkout, user directory or socket mounted, only the selected files.
  const job = spawn(
    'docker',
    [
      'run',
      '--rm',
      '--init',
      ...(out ? ['--cidfile', join(out, 'container')] : []),
      '-i',
      '--pull=never',
      '--network=none',
      '--read-only',
      '--user=1000:1000',
      '--security-opt=no-new-privileges',
      '--cap-drop=ALL',
      '--pids-limit=192',
      '--memory=1g',
      '--tmpfs=/tmp:rw,nosuid,nodev,mode=1777,size=256m',
      '--workdir=/tmp',
      '--entrypoint=/bin/sh',
      image,
      '-ec',
      'tar -xf - && exec node examples/app-kit/demo.mjs "$1"',
      'sh',
      mode,
    ],
    { stdio: ['pipe', out ? 'pipe' : 'inherit', 'inherit'], timeout: out ? 0 : 160000 },
  )
  const stop = () => {
    if (job.exitCode === null) job.kill('SIGTERM')
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  const active = out ? announce(job.stdout, out, mode === 'calendar-studio') : Promise.resolve()
  try {
    const [a, b] = await Promise.all([
      once(archive, 'close'),
      once(job, 'close'),
      pipeline(archive.stdout, job.stdin),
      active,
    ])
    assert.equal(a[0], 0)
    if (!out || ![130, 143].includes(b[0])) assert.equal(b[0], 0)
  } finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    stop()
  }
}

async function container(out) {
  const id = (await readFile(join(out, 'container'), 'utf8')).trim()
  assert.match(id, /^[a-f0-9]{64}$/)
  return id
}

// Only a service pin crosses from container output into a host command.
// The executable, subcommands, user and working directory are fixed here.
async function config(out, id, name, pin) {
  const args = ['exec', '-i', id, 'node', 'dist/cli.js', 'app-kit']
  if (name === 'author') args.push('author', '/tmp/studio')
  else {
    assert.match(pin, /^[a-f0-9]{64}$/)
    args.push('serve', '/tmp/studio', '--pin', pin)
  }
  const file = join(out, name + '.json')
  await writeFile(
    file,
    JSON.stringify({ mcpServers: { [name]: { command: 'docker', args } } }, null, 2) + '\n',
    { flag: 'wx', mode: 0o600 },
  )
  return file
}

async function announce(stream, out, calendar) {
  const lines = createInterface({ input: stream })
  let ready = false
  for await (const line of lines) {
    assert.ok(!ready && line.length <= 512)
    const pins = JSON.parse(line)
    const id = await container(out)
    const files = {}
    for (const name of calendar
      ? ['author', 'calendar', 'reader']
      : ['author', 'playlist', 'liked', 'reader'])
      files[name] = await config(out, id, name, pins[name])
    ready = true
    console.log(
      JSON.stringify(
        {
          files,
          container: id,
          connect: ['node', 'examples/app-kit/sandbox.mjs', 'connect', out, 'PIN'],
          review: ['node', 'examples/app-kit/sandbox.mjs', 'review', out, 'REQUEST'],
          lifetime: 'Ctrl+C or one hour',
        },
        null,
        2,
      ),
    )
  }
  assert.ok(ready, 'Studio stopped before publishing')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , command, out, pin, ...flags] = process.argv
  assert.ok(
    !flags.length || (command === 'review' && flags.length === 1 && flags[0] === '--confirm-write'),
  )
  assert.ok(out, 'Usage: node examples/app-kit/sandbox.mjs IMAGE_ID NEW_DIRECTORY [--calendar]')
  if (command === 'review') {
    assert.match(pin, /^[a-f0-9]{64}$/)
    execFileSync(
      'docker',
      [
        'exec',
        await container(out),
        'node',
        'dist/cli.js',
        'app-kit',
        'review',
        '/tmp/studio',
        pin,
        ...flags,
      ],
      { stdio: ['ignore', 'inherit', 'inherit'], timeout: 30000 },
    )
  } else if (command === 'connect') {
    assert.match(pin, /^[a-f0-9]{64}$/)
    console.log(await config(out, await container(out), 'tool-' + pin, pin))
  } else {
    assert.ok(pin === undefined || pin === '--calendar')
    assert.match(command, /^sha256:[a-f0-9]{64}$/)
    await sandbox(command, pin ? 'calendar-studio' : 'studio', resolve(out))
  }
}
