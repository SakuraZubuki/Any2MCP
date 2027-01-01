import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { once } from 'node:events'

const image = process.env.ANY2MCP_COLLECTION_IMAGE
test(
  'verify generated tools against real MPD, Taskwarrior and Calibre collections',
  { skip: !image, timeout: 180000 },
  async () => {
    assert.match(image, /^sha256:[a-f0-9]{64}$/)
    const root = fileURLToPath(new URL('../', import.meta.url))
    const { packages } = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'))
    const production = Object.keys(packages).filter(
      (p) =>
        /^node_modules\/(?:@[\w.-]+\/)?[\w.-]+$/.test(p) &&
        !packages[p].dev &&
        !packages[p].optional,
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
        'tar -xf - && exec node examples/app-kit/demo.mjs',
      ],
      { stdio: ['pipe', 'inherit', 'inherit'], timeout: 160000 },
    )
    const [a, b] = await Promise.all([
      once(archive, 'close'),
      once(job, 'close'),
      pipeline(archive.stdout, job.stdin),
    ])
    assert.equal(a[0], 0)
    assert.equal(b[0], 0)
  },
)
