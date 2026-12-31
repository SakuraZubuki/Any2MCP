import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

export async function ask(cli, args, root = process.cwd()) {
  const proc = spawn(process.execPath, [cli, 'live-agent', ...args, '--trace'], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  const done = new Promise((accept, reject) => {
    proc.once('error', reject)
    proc.once('close', (code) => (code === 0 ? accept() : reject(Error('LIVE_AGENT_EXIT'))))
  })
  // Observe completion immediately, even if stderr is still being drained.
  const log = createInterface({ input: proc.stderr })
  async function drain() {
    for await (const line of log) {
      try {
        const event = JSON.parse(line)
        if (event.type === 'search') console.log('模型提取检索词', event.query)
        if (event.type === 'reading') console.log('模型按主题选中', event.title)
        if (event.type === 'scope') console.log('本轮应用操作范围', event.intents)
        if (event.type === 'call') console.log('AI →', event.tool, JSON.stringify(event.input))
        if (event.type === 'review')
          console.log(
            '重新核对',
            event.untouched ??
              event.pendingForms ??
              event.pendingDialogs ??
              event.routes ??
              event.remaining ??
              event.visibleRows,
          )
        if (event.type === 'result' && event.output.addedLines?.length)
          console.log('界面 →', event.output.addedLines.join(' · '))
      } catch {
        console.error(line)
      }
    }
  }
  await Promise.all([done, drain()])
}
