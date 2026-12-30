import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import type { Page } from 'playwright-core'
import { launch } from '../browser.js'
import { VERSION } from '../version.js'
import { teachingPage } from './page.js'
import type { teacherConfig } from './session.js'

type Config = Awaited<ReturnType<typeof teacherConfig>>['mcpServers']['any2mcp_teacher']

// The CLI constructs the transport from grants. A document cannot supply a
// command, path, host, browser profile or a second connection.
export async function withDesk<T>(
  config: Config,
  headless: boolean,
  action: (page: Page) => Promise<T>,
) {
  const client = new Client({ name: 'any2mcp-teaching-desk', version: VERSION })
  try {
    await client.connect(new StdioClientTransport(config))
    const browser = await launch(headless)
    try {
      const context = await browser.newContext({
        offline: true,
        acceptDownloads: false,
        serviceWorkers: 'block',
        permissions: [],
        viewport: headless ? { width: 1360, height: 920 } : null,
      })
      await context.route('**/*', (r) => r.abort())
      await context.routeWebSocket('**/*', (s) => s.close())
      const page = await context.newPage()
      let valid = true
      const invalidate = () => {
        valid = false
        void context.close().catch(() => {})
      }
      page.on('framenavigated', invalidate)
      page.on('frameattached', invalidate)
      page.on('popup', invalidate)
      await page.exposeBinding(
        'teach',
        async (source, name: string, args: Record<string, unknown>) => {
          if (
            !valid ||
            source.page !== page ||
            source.frame !== page.mainFrame() ||
            page.url() !== 'about:blank'
          )
            throw new Error('TRACE_WINDOW')
          const response = await client
            .callTool({ name, arguments: args }, undefined, { timeout: 360000 })
            .catch(() => {
              throw new Error('TRACE_CONNECTION')
            })
          const first = Array.isArray(response.content) ? response.content[0] : undefined
          if (response.isError || !response.structuredContent)
            throw new Error(first?.type === 'text' ? first.text : 'TRACE_UNAVAILABLE')
          return response.structuredContent
        },
      )
      await page.setContent(teachingPage(config.args.includes('--keep-examples')))
      return await action(page)
    } finally {
      await browser.close().catch(() => {})
    }
  } finally {
    await client.close()
  }
}

export function teacherUI(config: Config) {
  return withDesk(config, false, async (page) => {
    if (!page.isClosed()) await page.waitForEvent('close', { timeout: 0 })
  })
}
