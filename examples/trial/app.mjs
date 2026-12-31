// Read-only SDK client for locally generated Any2MCP task bundles.
// Never load a saved command, runtime path or browser profile from the bundle.
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { isDeepStrictEqual as same } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readFile } from 'node:fs/promises'
import { launch } from '../../dist/browser.js'
import { identifier } from '../../dist/primitives.js'
import { checkValues, shape } from '../../dist/workflows/contracts.js'
import { VERSION } from '../../dist/version.js'

function fields(schema) {
  const s = shape(schema, 'trial')
  if (
    !s.required.length ||
    !same(Object.keys(s.properties).sort(), [...s.required].sort()) ||
    s.required.some((k) => s.properties[k].type !== 'string')
  )
    throw new Error('TRIAL_SCHEMA')
  return s
}
export function trialCatalog(page, limit = 16) {
  if (
    !page.tools?.length ||
    page.nextCursor !== undefined ||
    page.tools.length > limit ||
    new Set(page.tools.map((t) => t.name)).size !== page.tools.length
  )
    throw new Error('TRIAL_CATALOG')
  return page.tools.map((t) => {
    if (
      !identifier.safeParse(t.name).success ||
      t.annotations?.readOnlyHint !== true ||
      t.annotations?.destructiveHint !== false
    )
      throw new Error('TRIAL_READ_ONLY')
    return { name: t.name, inputs: fields(t.inputSchema), outputs: fields(t.outputSchema) }
  })
}

// Only callers in trusted local code construct the service. The browser can
// send just a catalog name plus validated input strings for one call.
export async function withTrial(service, options = {}, action) {
  const c = new Client({ name: 'any2mcp-trial', version: VERSION })
  try {
    await c.connect(new StdioClientTransport({ ...service, stderr: 'ignore' }))
    const listing = await c.listTools()
    return await trialWindow(
      trialCatalog(listing),
      (_name, run) => run(c, listing),
      options,
      action,
    )
  } finally {
    await c.close()
  }
}

// For a task gateway reuse the same SDK session. For a tool library the
// host opens a fresh process scoped to just the selected operation.
export async function trialWindow(
  tools,
  connect,
  { headless = false, examples = {}, hints = {}, groups = {} } = {},
  action,
) {
  const browser = await launch(headless)
  try {
    const context = await browser.newContext({
      offline: true,
      acceptDownloads: false,
      permissions: [],
      serviceWorkers: 'block',
      viewport: headless ? { width: 1280, height: 850 } : null,
    })
    await context.route('**/*', (r) => r.abort())
    await context.routeWebSocket('**/*', (s) => s.close())
    const page = await context.newPage()
    let active = false,
      valid = true
    const close = () => {
      valid = false
      void context.close().catch(() => {})
    }
    for (const event of ['framenavigated', 'frameattached', 'popup']) page.on(event, close)
    await page.exposeBinding('executeRead', async (source, name, args) => {
      if (
        !valid ||
        source.page !== page ||
        source.frame !== page.mainFrame() ||
        page.url() !== 'about:blank' ||
        active
      )
        return { error: 'BUSY' }
      const t = tools.find((t) => t.name === name)
      if (!t || !checkValues(t.inputs, args)) return { error: 'INPUT' }
      active = true
      try {
        return await connect(name, async (c, listing) => {
          if (!same(listing, await c.listTools())) return { error: 'CHANGED' }
          const reply = await c.callTool({ name, arguments: args }, undefined, { timeout: 120000 })
          if (reply.isError) {
            const code = reply.content?.[0]?.text
            return {
              error: ['AGREEMENT_INPUT', 'AGREEMENT_MISMATCH', 'AGREEMENT_UNAVAILABLE'].includes(
                code,
              )
                ? code
                : 'FAILED',
            }
          }
          if (
            !checkValues(t.outputs, reply.structuredContent) ||
            !same(listing, await c.listTools())
          )
            return { error: 'CHANGED' }
          return { values: reply.structuredContent }
        })
      } catch {
        return { error: 'FAILED' }
      } finally {
        active = false
      }
    })
    await page.setContent(await readFile(new URL('index.html', import.meta.url), 'utf8'))
    // Explicitly pass only UI field constraints. Never use descriptions or
    // plugin-provided HTML, and clear the last result when any input changes.
    await page.evaluate(({ tasks, examples }) => window.renderTrial(tasks, examples), {
      tasks: tools.map(({ name, inputs, outputs }) => ({
        name,
        hint: hints[name] ?? '',
        group: groups[name] ?? '',
        inputs: inputs.required.map((k) => {
          const { minLength, maxLength, enum: choices } = inputs.properties[k]
          return { key: k, minLength, maxLength, choices }
        }),
        outputs: outputs.required,
      })),
      examples,
    })
    if (action) return await action(page)
    if (!page.isClosed()) await page.waitForEvent('close', { timeout: 0 })
  } finally {
    await browser.close().catch(() => {})
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  if (!args.includes('--pin') || !args.includes('--tools'))
    throw new Error('Provide the reviewed serve-batch task names, --tools, --pin and exact grants.')
  await withTrial({
    command: process.execPath,
    args: [fileURLToPath(new URL('../../dist/cli.js', import.meta.url)), 'serve-batch', ...args],
  })
}
