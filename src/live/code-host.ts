import { randomBytes } from 'node:crypto'
import { rm, writeFile } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import { z } from 'zod'
import { editorRoot, installation, spawnEditor } from '../editor/host.js'
import { suite } from './code-bridge.js'

type Installation = Awaited<ReturnType<typeof installation>>
type Waiter = {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

// One in-flight message on a private local socket. No data goes to a peer
// until the extension has identified the session and the actual VS Code build.
export async function codeHost(app: Installation) {
  const root = await editorRoot(suite)
  const token = randomBytes(32).toString('hex')
  let peer: Socket | undefined, child: ReturnType<typeof spawnEditor> | undefined
  let pending: Waiter | undefined,
    stopped: Promise<void> | undefined,
    exited: Promise<void> | undefined
  const server = createServer()
  function fail(code: string) {
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(new Error(code))
      pending = undefined
    }
  }
  async function cleanup() {
    fail('CODE_CLOSED')
    if (server.listening) server.close()
    peer?.end()
    const process = child
    if (process && exited) {
      // Only ever signal the exact child this host started.
      const stop = (signal: NodeJS.Signals) => {
        if (process.exitCode === null && process.signalCode === null) process.kill(signal)
      }
      const gentle = setTimeout(() => stop('SIGTERM'), 3500)
      const force = setTimeout(() => stop('SIGKILL'), 6000)
      await exited
      clearTimeout(gentle)
      clearTimeout(force)
      process.stdout.destroy()
      process.stderr.destroy()
    }
    peer?.destroy()
    await rm(root, { recursive: true, force: true, maxRetries: 4 })
  }
  const close = () => (stopped ??= cleanup())
  const abort = (code: string) => {
    fail(code)
    void close().catch(() => {})
  }
  function receive(timeout: number) {
    return new Promise<unknown>((resolve, reject) => {
      pending = { resolve, reject, timer: setTimeout(() => abort('CODE_TIMEOUT'), timeout) }
    })
  }
  server.on('connection', (socket) => {
    if (peer || stopped) {
      socket.destroy()
      return
    }
    peer = socket
    server.close()
    let buffer = ''
    socket.setEncoding('utf8')
    socket.on('error', () => abort('CODE_CONNECTION'))
    socket.on('close', () => abort('CODE_CLOSED'))
    socket.on('data', (part: string) => {
      buffer += part
      if (!pending || buffer.length > 65536) return abort('CODE_RESPONSE')
      if (!buffer.includes('\n')) return
      try {
        const value = JSON.parse(buffer)
        buffer = ''
        clearTimeout(pending.timer)
        pending.resolve(value)
        pending = undefined
      } catch {
        abort('CODE_RESPONSE')
      }
    })
  })
  let counter = 0
  async function exchange(request: Record<string, unknown>) {
    if (stopped || !peer || peer.destroyed) throw new Error('CODE_CLOSED')
    if (pending) throw new Error('CODE_BUSY')
    const seq = ++counter
    const reply = receive(10000)
    peer.write(JSON.stringify({ seq, request }) + '\n')
    const raw = await reply
    const packet = z.strictObject({ seq: z.literal(seq), result: z.unknown() }).safeParse(raw)
    if (!packet.success) {
      abort('CODE_DOCUMENT')
      throw new Error('CODE_DOCUMENT')
    }
    return packet.data.result
  }
  try {
    await writeFile(join(root, 'nonce'), token, { flag: 'wx', mode: 0o600 })
    await new Promise<void>((resolve, reject) => {
      server.once('error', () => reject(new Error('CODE_LISTEN')))
      server.listen(join(root, 'live.sock'), resolve)
    })
    const proc = (child = spawnEditor(app, root))
    proc.stdout.resume()
    proc.stderr.resume()
    const ready = receive(30000)
    exited = new Promise<void>((resolve) => {
      proc.once('error', () => {
        resolve()
        abort('CODE_START')
      })
      proc.once('exit', () => {
        resolve()
        abort('CODE_EXIT')
      })
    })
    const hello = await ready
    if (
      !z.strictObject({ token: z.literal(token), version: z.literal(app.version) }).safeParse(hello)
        .success
    )
      throw new Error('CODE_HANDSHAKE')
    return { exchange, close }
  } catch (error) {
    await close()
    throw error
  }
}
