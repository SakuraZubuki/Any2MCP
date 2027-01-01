import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'

// Use only a file and digest the operator has explicitly selected.
const { ANY2MCP_MODEL_FILE: model, ANY2MCP_MODEL_SHA256: expected } = process.env
if (!model || !expected || !/^[a-f0-9]{64}$/.test(expected))
  throw new Error('Set ANY2MCP_MODEL_FILE and ANY2MCP_MODEL_SHA256 for the optional GGUF launcher.')
const digest = createHash('sha256')
for await (const chunk of createReadStream(model)) digest.update(chunk)
if (digest.digest('hex') !== expected) throw new Error('MODEL_CHANGED')
const socket = createServer()
socket.listen(0, '127.0.0.1')
await once(socket, 'listening')
const port = socket.address().port
await new Promise((done) => socket.close(done))
const endpoint = 'http://127.0.0.1:' + port
const child = spawn(
  'llama-server',
  [
    '--model',
    model,
    '--alias',
    'local-operator',
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
    '--no-webui',
    '--parallel',
    '1',
    '--ctx-size',
    '16384',
    '--reasoning',
    'off',
  ],
  {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'en_US.UTF-8' },
  },
)
const exited = new Promise((done) => child.once('close', done))
const stop = () => {
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
}
let started = false,
  failed = false
child.on('error', () => {
  failed = true
})
function status(chunk) {
  if (chunk.toString().includes('listening on ' + endpoint)) started = true
}
child.stdout.on('data', status)
child.stderr.on('data', status)
process.once('exit', stop)
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, () => {
    stop()
    process.exit(130)
  })
try {
  for (let i = 0; i < 300 && !started && !failed && child.exitCode === null; i++) await wait(200)
  if (!started || failed || child.exitCode !== null) throw new Error('LOCAL_MODEL_START')
  console.log('本机模型已就绪。任务结束后会关闭服务。')
  process.argv.push('--endpoint', endpoint)
  if (process.argv[2] === '--agent') {
    // Connect to already generated services. Keep both approvals explicit.
    const { Command } = await import('commander')
    const { resolve, join } = await import('node:path')
    const { readFile } = await import('node:fs/promises')
    const { ask } = await import('./ask.mjs')
    const command = new Command()
      .argument('<bundle>')
      .requiredOption('--pin <digest>')
      .requiredOption('--goal <request>')
      .requiredOption('--out <folder>')
      .requiredOption('--endpoint <origin>')
      .option('--confirm-open')
      .option('--linux-image <id>', '本次允许使用的完整本机 Linux 镜像 ID')
      .option('--confirm-edit')
      .option('--confirm-store')
      .option('--read-only')
      .option('--pipe-text <text>')
      .option('--pipe-result')
      .option('--with-linux-image <id>')
      .option('--with <bundle>')
      .option('--with-pin <digest>')
      .option('--confirm-share')
      .option('--max-steps <limit>')
      .option('--installed')
      .parse(process.argv.slice(3), { from: 'user' })
    const options = command.opts()
    const cli = options.installed
      ? resolve('node_modules/any2mcp/dist/cli.js')
      : fileURLToPath(new URL('../../dist/cli.js', import.meta.url))
    await ask(cli, [
      command.args[0],
      '--pin',
      options.pin,
      '--endpoint',
      endpoint,
      '--model',
      'local-operator',
      '--goal',
      options.goal,
      '--out',
      options.out,
      ...(options.confirmOpen ? ['--confirm-open'] : []),
      ...(options.linuxImage !== undefined ? ['--linux-image', options.linuxImage] : []),
      ...(options.confirmEdit ? ['--confirm-edit'] : []),
      ...(options.confirmStore ? ['--confirm-store'] : []),
      ...(options.readOnly ? ['--read-only'] : []),
      ...(options.pipeText !== undefined ? ['--pipe-text', options.pipeText] : []),
      ...(options.pipeResult ? ['--pipe-result'] : []),
      ...(options.withLinuxImage !== undefined
        ? ['--with-linux-image', options.withLinuxImage]
        : []),
      ...(options.with ? ['--with', options.with] : []),
      ...(options.withPin ? ['--with-pin', options.withPin] : []),
      ...(options.confirmShare ? ['--confirm-share'] : []),
      ...(options.maxSteps ? ['--max-steps', options.maxSteps] : []),
    ])
    const session = JSON.parse(await readFile(join(options.out, 'session.json'), 'utf8'))
    console.log(session.binding ? '传值结果' : '模型回答', session.answer)
    for (const view of [session.final, session.other])
      if (view?.text) console.log('实际回读', view.text)
    console.log('会话与回读文件', resolve(options.out))
  } else if (process.argv[2] === '--desktop') {
    process.argv.splice(2, 1)
    await import('../desktop-live/demo.mjs')
  } else if (process.argv[2] === '--notebooks') {
    process.argv.splice(2, 1)
    await import('../notebooks/demo.mjs')
  } else if (process.argv[2] === '--documents') {
    process.argv.splice(2, 1)
    await import('../documents/demo.mjs')
  } else if (process.argv[2] === '--persistence') {
    process.argv.splice(2, 1)
    await import('../persistence/demo.mjs')
  } else if (process.argv[2] === '--navigation') {
    process.argv.splice(2, 1)
    await import('../navigation/demo.mjs')
  } else if (process.argv[2] === '--dialogs') {
    process.argv.splice(2, 1)
    await import('../dialogs/demo.mjs')
  } else if (process.argv[2] === '--collections') {
    process.argv.splice(2, 1)
    await import('../collections/demo.mjs')
  } else if (process.argv[2] === '--explore') {
    process.argv.splice(2, 1)
    await import('../explore/demo.mjs')
  } else await import('./demo.mjs')
} finally {
  stop()
  const timer = setTimeout(() => {
    if (child.exitCode === null) child.kill('SIGKILL')
  }, 5000)
  await exited
  clearTimeout(timer)
}
