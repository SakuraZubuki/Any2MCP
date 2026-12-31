import { createInterface } from 'node:readline'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Command } from 'commander'
const collect = (value, values) => [...values, value]
const command = new Command()
  .name('npm run connect --')
  .argument('<app-or-entry>', 'macOS 应用或本机 HTML 入口')
  .option('--installed', '使用当前目录安装的 Any2MCP')
  .option('--window', '跳过静态接口检查，使用 macOS 窗口接入')
  .option('--menus', '使用窗口接入并列出顶层菜单名称，不展开菜单')
  .option('--menu <名称>', '使用窗口接入并读取指定顶层菜单的项目，可重复', collect, [])
  .option('--headless', '在后台操作网页')
  .option('--page <path>', '允许使用的附页，相对于 HTML 入口目录，可重复', collect, [])
  .option('--asset <path>', '允许使用的本地脚本或样式，可重复', collect, [])
  .allowExcessArguments(false)
  .parse()
const { installed, headless, page, asset, window, menus, menu } = command.opts()
const windowOnly = window || menus || menu.length > 0
const local = (path) => fileURLToPath(new URL(path, import.meta.url))
const terminal = createInterface({ input: process.stdin, output: process.stdout })
const lines = terminal[Symbol.asyncIterator]()
async function prompt(s) {
  process.stdout.write(s + '  ')
  const line = await lines.next()
  return line.done ? '' : line.value.trim()
}
const pretty = (s) => JSON.stringify(s).replace(/[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '�')
const cli = installed ? resolve('node_modules/any2mcp/dist/cli.js') : local('../../dist/cli.js')
function request(...args) {
  return JSON.parse(
    execFileSync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'inherit'],
      maxBuffer: 8 * 1024 * 1024,
      timeout: 300000,
    }),
  )
}

async function chooseInterface(target) {
  const { bundle, version, provider, candidates, sourceDigest } = request('analyze', target)
  console.log('应用声明', pretty(bundle), pretty(version))
  if (!candidates.length) {
    console.log('未发现可试验的内置接口。可以单独授权查看窗口。')
    return 'window'
  }
  console.log('以下为候选动作，尚未执行。仅选择可信应用。')
  candidates.forEach((name, i) => console.log(i + 1, pretty(name)))
  const edit = provider === 'office'
  const grant = edit ? 'EXPORT' : 'TEST'
  console.log(
    edit
      ? '授权后会运行 Office，用合成数据试验导出，并允许 AI 在会话中创建文档或表格。'
      : '授权后会运行应用自带的语言服务，用合成数据试验。只处理传入的文本。',
  )
  const input = await prompt(
    '输入 ' +
      grant +
      ' 试验全部，或追加编号选择动作，例如 ' +
      grant +
      ' 1。输入 WINDOW 改用窗口，直接回车取消。',
  )
  if (!input) return
  if (input === 'WINDOW') return 'window'
  const [permission, ...numbers] = input.split(/[\s,，]+/)
  if (permission !== grant) throw Error('未授权试验。')
  const scope = [...new Set(numbers)].map((n) => {
    const name = candidates[Number(n) - 1]
    if (!/^[1-9][0-9]?$/.test(n) || !name) throw Error('动作编号无效。')
    return '--only=' + name
  })
  return [
    '--confirm-trials',
    '--expect',
    sourceDigest,
    ...(edit ? ['--confirm-edit'] : []),
    ...scope,
  ]
}

async function chooseControls({ approval, candidates, menus: roots }) {
  if (roots) {
    console.log('可用顶层菜单', pretty(roots))
    if (roots.length && !menu.length) console.log('可用 --menu <名称> 重新预览指定菜单的项目。')
  }
  if (!candidates.length) return []
  candidates.forEach(({ title, control }, i) =>
    console.log(i + 1, pretty(title || control.label), control.kind),
  )
  console.log('所选控件将在每次连接时允许实际操作，可能产生外部影响。')
  const selection = await prompt('输入允许 AI 使用的控件编号，多个用空格隔开。直接回车仅供读取。')
  if (!selection) return []
  const chosen = [...new Set(selection.split(/[\s,，]+/))].map((n) => {
    const item = candidates[Number(n) - 1]
    if (!/^[1-9][0-9]?$/.test(n) || !item?.name) throw Error('控件编号无效。只读预览已保留。')
    return item
  })
  if (!approval) throw Error('缺少窗口预览摘要。只读预览已保留。')
  const scope = ['--confirm-edit', '--approve-visible', approval]
  for (const item of chosen) scope.push('--allow-tool', item.name)
  if (chosen.some(({ control }) => control.kind === 'menu')) {
    console.log('所选菜单项需要试验。将在应用内真实执行两轮所选动作，并重新启动应用两次。')
    console.log(
      '请仅在获准试用且无外部影响的应用中继续。所选动作',
      pretty(chosen.map((c) => c.title || c.control.label)),
    )
    if ((await prompt('输入 TRIAL 确认试验，直接回车保留只读预览并退出。')) !== 'TRIAL') return
    scope.push('--confirm-trials')
  }
  return scope
}

async function run() {
  const target = realpathSync(command.args[0])
  const desktop = target.endsWith('.app')
  if (!desktop && !target.endsWith('.html')) throw Error('请选择 .app 或本机 HTML 入口。')
  if (desktop && (page.length || asset.length || headless))
    throw Error('附页、网页资源和后台模式仅适用于 HTML。')
  if (!desktop && windowOnly) throw Error('--window、--menus 和 --menu 只适用于 macOS 应用。')
  const mode = desktop && !windowOnly ? await chooseInterface(target) : 'window'
  if (!mode) return
  const native = Array.isArray(mode)
  if (!native) {
    console.log('将启动并读取', pretty(target))
    console.log(
      desktop
        ? '只选可信应用。启动可能联网、恢复数据或更改偏好。没有系统沙箱。请先退出应用。'
        : '请使用可信、允许执行和查看的非敏感离线网页。打开时可能执行页面脚本。',
    )
    if (page.length) console.log('允许访问的附页', pretty(page))
    if (asset.length) console.log('允许载入的资源', pretty(asset))
    if (menu.length) console.log('允许读取项目的菜单', pretty(menu))
    else if (menus) console.log('只列出顶层菜单名称，不展开菜单。')
    if ((await prompt('输入 OPEN 授权启动和只读预览，直接回车取消。')) !== 'OPEN') return
  }
  const parent = installed ? process.cwd() : resolve('.any2mcp')
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  const out = mkdtempSync(join(parent, 'my-service.'))
  const create = (dir, args = []) =>
    request(
      native ? 'analyze' : desktop ? 'live-desktop' : 'live-explore',
      target,
      '--confirm-open',
      '--out',
      dir,
      ...(desktop || headless ? [] : ['--visible']),
      ...page.map((path) => '--page=' + path),
      ...asset.map((path) => '--asset=' + path),
      ...(menus ? ['--menus'] : []),
      ...menu.map((name) => '--menu=' + name),
      ...args,
    )
  let dir = join(out, native ? 'service' : 'view')
  let report = create(dir, native ? mode : [])
  if (!native) {
    const preview = report
    console.log('预览报告', join(dir, 'report.json'))
    const scope = desktop ? await chooseControls(preview.identity) : []
    if (!scope) return
    if (!desktop) {
      console.log('可选的探索会在多个临时副本里填写、点击并发布验证过的工具。')
      console.log(
        '使用 STORE 时会把应用内的 localStorage 和受支持的 IndexedDB 数据以明文保存在服务目录。不要用于敏感内容。',
      )
      const choice = await prompt(
        '输入 TEST 允许临时试用与操作，输入 STORE 允许试用、操作并跨连接保存数据。直接回车仅供读取。',
      )
      if (choice === 'TEST') scope.push('--confirm-edit')
      else if (choice === 'STORE') scope.push('--confirm-edit', '--confirm-store')
      else if (choice) throw Error('没有授权。只读预览已保留。')
    }
    if (scope.length) {
      dir = join(out, 'service')
      report = create(dir, scope)
      const key = desktop ? 'approval' : 'resourceDigest'
      if (!preview.identity[key] || preview.identity[key] !== report.identity[key]) {
        rmSync(dir, { recursive: true, force: true })
        throw Error('目标已变化，已撤下本次生成的可写服务，请重新预览。')
      }
    }
  } else {
    console.log('试验报告', join(dir, 'report.json'))
    console.log('核对并保留服务摘要', report.pin)
  }
  console.log('本机 MCP 配置', join(dir, 'mcp.json'))
  console.log('可用工具', report.actions.join(' · '))
  if (report.store) {
    console.log('只读配置', join(dir, 'read-only.mcp.json'))
    console.log('核对并保留服务摘要', report.pin)
  }
  console.log('可以把上方配置中的服务条目加入自己的 MCP 客户端。保留应用与服务的原始路径。')
  console.log('本机模型将收到目标和界面数据，并保存任务记录。')
  const goal = await prompt('输入任务让本机 AI 使用这份 MCP。直接回车只生成服务。')
  if (!goal) return
  terminal.close()
  execFileSync(
    process.execPath,
    [
      local('./local.mjs'),
      '--agent',
      dir,
      ...(installed ? ['--installed'] : []),
      '--pin',
      report.pin,
      '--confirm-open',
      ...(report.edit ? ['--confirm-edit'] : []),
      ...(report.store ? ['--confirm-store'] : []),
      ...(page.length ? ['--max-steps', '24'] : []),
      '--goal',
      goal,
      '--out',
      join(out, 'result'),
    ],
    { stdio: ['ignore', 'inherit', 'inherit'] },
  )
}
try {
  await run()
} catch (e) {
  console.error(e.status ? '运行未完成，请查看上面的错误。' : e.message)
  process.exitCode = 1
} finally {
  terminal.close()
}
