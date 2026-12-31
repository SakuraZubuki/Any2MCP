import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { commands, using } from '../walkthrough/support.mjs'
import { startSite } from './site.mjs'

function verify(value) {
  if (!value) throw new Error('WIZARD_DESK_INVALID')
}
function explain(error) {
  const code = String(error.stderr ?? error.message)
  if (code.includes('HOLDOUT')) return '验收未通过。请检查最后一行的输入和答案。'
  if (code.includes('AMBIGUOUS')) return '多条路线都能解释训练行。请再添加一组有区分度的示范。'
  if (code.includes('NO_MATCH')) return '没有一条路线符合训练数据。请核对输入和最终答案。'
  if (code.includes('BUDGET')) return '分支或步骤过多，已停止尝试。'
  if (code.includes('CHANGED')) return '应用内容或控件已变化，请重新审阅后再教学。'
  if (code.includes('DENIED')) return '页面有不允许的操作，已停止访问。'
  if (/WIZARD_(DOCUMENT|PAGE|LAYOUT|STAGE)/.test(code))
    return '无法读取稳定的本机计算页面，请检查服务及控件。'
  return '无法验证这组数据。请检查输入范围、本机服务和应用版本。'
}

// Capture only the bundled calculator, after the generic learner has already
// picked the route. User-supplied pages are never shown in the teaching window.
async function replay(site, contract, sample, backend) {
  const { launch } = await backend('browser.js')
  const { withPage } = await backend('widget/page.js')
  const { readStage } = await backend('wizard/dom.js')
  const browser = await launch()
  try {
    return await withPage(browser, site, async (page) => {
      await page.setViewportSize({ width: 480, height: 450 })
      async function capture() {
        const bytes = await page.locator('main').screenshot()
        return 'data:image/png;base64,' + bytes.toString('base64')
      }
      const shots = []
      for (const step of contract.steps) {
        const stage = await readStage(page)
        verify(stage.digest === step.digest)
        for (const [i, key] of step.fields.entries()) {
          const field = page.locator('input,select').nth(i)
          if (stage.fields[i].kind === 'select')
            await field.selectOption({ value: sample.input[key] })
          else await field.fill(sample.input[key])
          await field.blur()
        }
        const button = page.getByRole('button').nth(step.button)
        await button.focus()
        shots.push({ action: await button.innerText(), image: await capture() })
        await button.click()
      }
      const stage = await readStage(page)
      verify(
        stage.digest === contract.terminal.digest &&
          stage.displays[contract.terminal.output] === sample.expected,
      )
      const output = page.locator('output').nth(contract.terminal.output)
      shots.push({ action: await output.getAttribute('aria-label'), image: await capture() })
      return shots
    })
  } finally {
    await browser.close()
  }
}

export async function session(opts) {
  const synthetic = opts.url === undefined
  if (opts.check && !synthetic) throw new Error('WIZARD_DESK_CHECK 自动验收仅允许内置示例。')
  const runtime = opts.installed
    ? resolve('node_modules/any2mcp/dist')
    : fileURLToPath(new URL('../../dist', import.meta.url))
  const backend = (path) => import(pathToFileURL(join(runtime, path)).href)
  const { identifier, localOrigin, pathName } = await backend('primitives.js')
  const { parseExamples } = await backend('widget/index.js')
  const { wizardText } = await backend('wizard/contract.js')
  const { loadTools } = await backend('capability.js')
  const { catalogPin } = await backend('team/contract.js')
  const { transportOptions } = await backend('client.js')
  if (!synthetic) {
    try {
      const u = new URL(opts.url)
      const target = localOrigin.parse(u.origin) + pathName.parse(u.pathname)
      verify(opts.url === target || opts.url === u.origin)
    } catch {
      throw new Error('WIZARD_DESK_URL 仅允许 http://127.0.0.1 加 1024 以上端口和简单路径。')
    }
  }
  const out = resolve(opts.out)
  await mkdir(dirname(out), { recursive: true, mode: 0o700 })
  await mkdir(out, { mode: 0o700 })
  const root = await realpath(out)
  const bundle = join(root, 'bundle')
  const tools = join(bundle, 'tools')
  const { run, save } = commands(root, opts.installed)
  const site = synthetic ? await startSite() : null
  const url = site?.url ?? opts.url
  const { origin, pathname } = new URL(url)
  const restart = site ? 'node examples/wizard-desk/site.mjs --port ' + site.port : null
  const request = z.strictObject({
    approved: z.literal(true),
    url: z.literal(url),
    name: identifier,
    examples: z.unknown(),
  })
  let published,
    busy = false
  async function learn(name, examples, keys) {
    const lesson = await mkdtemp(join(root, '.lesson-'))
    try {
      const file = join(lesson, 'examples.json')
      const candidate = join(lesson, 'tools')
      await writeFile(file, JSON.stringify(examples), { flag: 'wx', mode: 0o600 })
      const report = await run(
        'learn-wizard',
        url,
        '--confirm-wizard',
        '--name',
        name,
        '--examples',
        file,
        '--tools',
        candidate,
      )
      const manifests = await loadTools(candidate)
      const tool = manifests[0]
      const c = tool.contract
      const { steps, output, training, heldOut, candidates, survivors, probes } = report
      verify(
        manifests.length === 1 &&
          tool.name === name &&
          tool.origin === origin &&
          tool.path === pathname &&
          c.provider === 'wizard' &&
          report.authorization === 'none' &&
          same(
            c.inputs.map((v) => v.name),
            keys,
          ) &&
          same(
            c.steps.map(({ fields, button }) => ({ fields, button })),
            steps,
          ) &&
          output === c.terminal.output &&
          same(c.survivors, survivors) &&
          c.candidates === candidates &&
          c.probes === probes &&
          c.training === training &&
          training === examples.training.length &&
          c.heldOut === heldOut &&
          heldOut === examples.heldOut.length,
      )
      if (site) verify(createHash('sha256').update(site.html).digest('hex') === c.documentDigest)
      const shots = site ? await replay(site, c, examples.training[0], backend) : []
      const pin = catalogPin(manifests)
      await mkdir(bundle, { mode: 0o700 })
      await rename(candidate, tools)
      const cfg = await run(
        'config',
        '--tools',
        tools,
        '--pin',
        pin,
        '--only',
        name,
        '--allow-origin',
        origin,
      )
      const expected = transportOptions(tools, {
        pin,
        only: [name],
        allowOrigin: [origin],
        allowWrite: [],
      })
      verify(same(cfg, JSON.parse(JSON.stringify({ mcpServers: { any2mcp: expected } }))))
      if (site)
        await writeFile(join(root, 'restart.txt'), restart + '\n', { flag: 'wx', mode: 0o600 })
      await save('bundle/mcp.json', cfg)
      const proof = {
        name,
        pin,
        steps,
        output,
        training,
        heldOut,
        candidates,
        survivors,
        probes,
        documentDigest: c.documentDigest,
      }
      published = { proof, config: cfg.mcpServers.any2mcp, keys }
      return { ...proof, shots }
    } finally {
      await rm(lesson, { recursive: true, force: true })
    }
  }
  async function train(raw) {
    const req = request.safeParse(raw)
    if (!req.success || busy || published) return { error: '请检查网址、名称和试算授权。' }
    let rows
    try {
      rows = parseExamples(req.data.examples, 4)
      for (const sample of [...rows.training, ...rows.heldOut])
        for (const value of Object.values(sample.input)) wizardText.parse(value)
    } catch {
      return { error: '请用不同输入和变化的答案，避免敏感字段、首尾空格或空值。' }
    }
    busy = true
    try {
      return await learn(
        req.data.name,
        { training: rows.training, heldOut: rows.heldOut },
        rows.keys,
      )
    } catch (e) {
      return { error: explain(e) }
    } finally {
      busy = false
    }
  }
  async function ask(raw) {
    if (!published || busy) return { error: '请先完成教学。' }
    const { proof, config, keys } = published
    const req = z.strictObject(Object.fromEntries(keys.map((k) => [k, wizardText]))).safeParse(raw)
    if (!req.success) return { error: '输入字段或格式不符合要求。' }
    busy = true
    try {
      return await using(config, async ({ client, call }) => {
        const list = await client.listTools()
        verify(
          !list.nextCursor &&
            list.tools.length === 1 &&
            list.tools[0].name === proof.name &&
            list.tools[0].annotations?.readOnlyHint,
        )
        return z
          .strictObject({ result: z.string().min(1).max(4096) })
          .parse(await call(proof.name, req.data))
      })
    } catch (e) {
      return { error: explain(e) }
    } finally {
      busy = false
    }
  }
  return {
    root,
    site,
    info: { url, synthetic, restart },
    train,
    ask,
    get published() {
      return published
    },
  }
}
