import { createInterface } from 'node:readline'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { Command } from 'commander'
const collect = (value, values) => [...values, value]
// The optional model launcher belongs to the checkout. The packaged CLI
// resolves its generator next to itself, never from the caller's directory.
const demo = existsSync(new URL('./local.mjs', import.meta.url))
const command = new Command()
  .name('any2mcp connect')
  .argument('<app-or-entry>', 'macOS .app、Linux /usr/bin 下的 ELF 程序或本机 HTML 入口')
  .option('--window', '使用窗口接入，macOS 跳过静态接口检查，Linux 默认启用')
  .option('--auto', '只读查看桌面窗口，自动推荐操作、字段或设置试验，确认后才试写')
  .option('--auto-document', '只读查找唯一空白文档，不读取菜单，确认后才试写')
  .option('--linux-image <id>', '在本机可信镜像中启动 /usr/bin 下的应用，需完整 sha256 镜像 ID')
  .option('--menus', '列出桌面应用的顶层菜单名称，不展开菜单')
  .option('--menu <名称>', '读取指定顶层菜单的项目，可重复，最多 6 个', collect, [])
  .option('--learn-text', '配合 --menu 从空白编辑器和所选菜单命令学习文本变换')
  .option('--discover-text', '配合 --menu 自动组合所选菜单命令，在空白编辑器中探索文本变换')
  .option('--discover-effects', '选择一个字段和 1 至 5 个按钮或菜单命令，试验同一字段的可重复变化')
  .option('--discover-fields', '无需模型，先核对试写样本，再从字段间的变化发现表单工具')
  .option('--discover-settings', '只读预览整数和开关设置，确认后逐项试写并恢复初始值')
  .option('--discover-stepper', '只读预览一对增减按钮，确认后验证步长并生成设值工具')
  .option('--discover-choice', '预览一组互斥选项和可选的增减按钮，确认后验证切换与恢复')
  .option(
    '--suggest <goal>',
    '从同一应用的 1 至 4 个目标生成一份 MCP，每项目标指定一次',
    collect,
    [],
  )
  .option('--suggest-effects <goal>', '让本机模型按目标建议字段和命令，经人工确认后再试验')
  .option('--suggest-form <goal>', '让本机模型建议表单输入、独立结果字段和可选按钮，确认后试验')
  .option('--endpoint <origin>', '本机模型地址 http://127.0.0.1:端口，用于获取建议及后续任务')
  .option('--model <name>', '用于获取建议及后续任务的本机模型名')
  .option('--learn-task <json>', '从 JSON 示范和留出样本学习桌面任务，按需用 --menu 展开菜单')
  .option('--discover-task <json>', '只提供输入和期望结果，自动组合获准控件来探索桌面任务')
  .option('--discover-operations', '按窗口控件建议可试验的桌面操作，无需示范文件或逐项选择')
  .option('--headless', '在后台操作网页')
  .option('--page <path>', '允许使用的附页，相对于 HTML 入口目录，可重复', collect, [])
  .option('--asset <path>', '允许使用的本地脚本或样式，可重复', collect, [])
  .allowExcessArguments(false)
if (demo) command.option('--installed', '使用当前目录安装的 Any2MCP')
command.parse()
const {
  installed,
  headless,
  page,
  asset,
  window,
  auto: automatic,
  autoDocument,
  menus,
  menu,
  linuxImage,
  learnText,
  discoverText,
  discoverEffects,
  discoverFields,
  discoverSettings,
  discoverStepper,
  discoverChoice,
  suggest: goals,
  suggestEffects,
  suggestForm,
  endpoint,
  model,
  learnTask,
  discoverTask,
  discoverOperations,
} = command.opts()
const textFlag = learnText ? '--learn-text' : discoverText ? '--discover-text' : undefined
const taskFile = discoverTask ?? learnTask
const taskFlag = discoverTask !== undefined ? '--discover-task' : '--learn-task'
const task = taskFile !== undefined
const batch = goals.length > 0
const form = suggestForm !== undefined
const suggestionGoals = batch ? goals : [suggestForm ?? suggestEffects]
const suggestionFlag = batch ? '--suggest' : form ? '--suggest-form' : '--suggest-effects'
const suggesting = batch || form || suggestEffects !== undefined
const effects = discoverEffects || suggestEffects !== undefined
const adjustmentFlags = {
  settings: discoverSettings,
  stepper: discoverStepper,
  choice: discoverChoice,
}
const adjustments = Object.keys(adjustmentFlags)
const adjustment = adjustments.find((name) => adjustmentFlags[name])
const autoFlag = autoDocument ? '--auto-document' : automatic ? '--auto' : undefined
const usesPlans = batch || discoverFields || !!adjustment || !!autoFlag
const discovery = discoverOperations || effects || form || usesPlans
const windowOnly = window || menus || menu.length > 0 || task || discovery
const heading = (s) =>
  typeof s === 'string' && s && s.trim() === s && s.length <= 120 && !/[\p{Cc}\p{Cf}]/u.test(s)
const suggestionLabel = (s) => heading(s) && !/[›\p{Cs}]/u.test(s)
const linuxPath = /^\/usr\/bin\/[A-Za-z0-9][A-Za-z0-9+._-]{0,119}$/
const unique = (names) => new Set(names.map((s) => s.normalize('NFC'))).size === names.length
const local = (path) => fileURLToPath(new URL(path, import.meta.url))
const terminal = createInterface({ input: process.stdin, output: process.stdout })
const lines = terminal[Symbol.asyncIterator]()
async function prompt(s) {
  process.stdout.write(s + '  ')
  const line = await lines.next()
  return line.done ? '' : line.value.trim()
}
const pretty = (s) =>
  JSON.stringify(s).replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (c) => '\\u{' + c.codePointAt(0).toString(16) + '}',
  )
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

function checkLinuxProgram(input, target) {
  if (!linuxPath.test(input) || !linuxPath.test(target) || !statSync(target).isFile())
    throw Error('请提供 /usr/bin 下单个 Linux 程序的绝对路径，不要附带参数。')
  accessSync(target, constants.X_OK)
  const fd = openSync(target, 'r')
  try {
    const magic = Buffer.alloc(4)
    readSync(fd, magic)
    if (magic.readUInt32BE() !== 0x7f454c46) throw Error('仅支持可执行的 ELF 文件，不接受脚本。')
  } finally {
    closeSync(fd)
  }
}

const taskKinds = ['press', 'menu', 'text', 'multiline', 'range']
const digest = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)

const reasons = new Map([
  ['training-digit', '训练输入中用到的数字'],
  ['integer-operation', '训练样例对应的整数运算'],
  ['finish', '显示计算结果的按键'],
  ['input-label', '控件标签匹配输入参数'],
  ['input-domain', '输入类型和范围与示范相符'],
  ['select-text', '选择待处理文本'],
  ['task-phrase', '动作名称匹配任务名'],
  ['numeric-direction', '调整方向与训练样例相符'],
  ['form-action', '表单的计算或预览动作'],
])
const operationKinds = new Map([
  ['editor', { label: '编辑器文本变换', kinds: ['multiline', 'menu'] }],
  ['keypad', { label: '计算器按键运算', kinds: ['press'] }],
  ['rgb', { label: 'RGB 颜色转换', kinds: ['range'] }],
])
function checkProposal(proposal, { approval, candidates }) {
  if (proposal == null) return
  function invalid() {
    throw Error('建议控件与只读预览不符，已停止。请重新预览。')
  }
  const { controls, finish } = proposal
  const operation = operationKinds.get(proposal.kind)
  if (
    ((discoverOperations || automatic) && !operation) ||
    !digest(approval) ||
    !digest(proposal.approval) ||
    proposal.approval === approval ||
    !Array.isArray(controls) ||
    controls.length < 1 ||
    controls.length > 16
  )
    invalid()
  const chosen = controls.map((item) => {
    const candidate = candidates.find((c) => c.name === item?.name)
    if (!candidate) invalid()
    const { kind, groups = [], label } = candidate.control
    if (
      !/^desktop_[a-z0-9_]{1,55}$/.test(item.name) ||
      item.name === 'desktop_read' ||
      !(discoverOperations || automatic ? operation.kinds : taskKinds).includes(kind) ||
      !Array.isArray(groups) ||
      ![...groups, label].every((s) => typeof s === 'string' && s.trim()) ||
      typeof item.title !== 'string' ||
      item.title !== candidate.title ||
      item.title !== [...groups, label].join(' › ') ||
      typeof item.reason !== 'string' ||
      !item.reason.trim() ||
      item.reason.length > 256
    )
      invalid()
    if (
      automatic &&
      (!isDeepStrictEqual(item, {
        name: candidate.name,
        title: candidate.title,
        reason: item.reason,
      }) ||
        ![...groups, label].every(suggestionLabel))
    )
      invalid()
    return candidate
  })
  if (!unique(chosen.map((c) => c.name))) invalid()
  if (automatic) {
    const { kind, approval } = proposal
    if (
      !isDeepStrictEqual(proposal, {
        kind,
        approval,
        controls,
        ...(kind === 'keypad' && { finish }),
      })
    )
      invalid()
    if (
      kind === 'editor' &&
      (chosen.length < 2 ||
        chosen.length > 7 ||
        !chosen.every((c, i) => c.control.kind === (i ? 'menu' : 'multiline')))
    )
      invalid()
    if (
      kind === 'rgb' &&
      (chosen.length !== 3 ||
        !chosen.every(
          ({ control: c }, i) =>
            !c.groups?.length &&
            c.min === 0 &&
            c.max === 255 &&
            c.label.normalize('NFKC').toLowerCase().replace(/:$/, '') ===
              ['red', 'green', 'blue'][i],
        ))
    )
      invalid()
  }
  const last = chosen.find((c) => c.name === finish)
  if (finish !== undefined && last?.control.kind !== 'press') invalid()
  if (proposal.kind === 'keypad') {
    const pad = keypadButtons(candidates)
    const expected = [...'0123456789', ...keypadOperators.keys(), '=']
      .map((key) => pad.get(key))
      .filter(Boolean)
    if (
      !last ||
      pad.get('=') !== last ||
      chosen.length < 12 ||
      !isDeepStrictEqual(chosen, expected)
    )
      invalid()
  }
  return { approval: proposal.approval, chosen, controls, last, operation }
}

function showProposal({ controls, last }) {
  console.log('建议控件及理由，请逐项核对')
  for (const { title, name, reason } of controls)
    console.log('·', pretty(title), pretty(name), pretty(reasons.get(reason) ?? reason))
  if (last) console.log('仅可用于最后一步的按键', pretty(last.title), pretty(last.name))
  else console.log('本建议没有限定末键。')
}

async function chooseOperations(proposal) {
  if (!proposal) {
    console.log('未找到明确的操作建议，已保留只读服务。')
    console.log(
      '如需手选控件，请去掉 --discover-operations，改用 --window。编辑器可加 --menu Edit --discover-text。',
    )
    return { scope: [] }
  }
  console.log('建议试验', proposal.operation.label)
  showProposal(proposal)
  console.log(
    '程序会用合成样本反复操作上述控件，可能多次启动应用。请确认每项操作都没有外部副作用。',
  )
  console.log('只发布通过验证的操作和读取工具。')
  if ((await prompt('输入 TRIAL 确认试验，直接回车保留只读服务并退出。')) !== 'TRIAL')
    return { scope: [] }
  return {
    scope: [
      '--discover-operations',
      '--approve-operations',
      proposal.approval,
      '--confirm-edit',
      '--confirm-trials',
    ],
  }
}

function matchesOperations(
  { operationProposal: proposal, identity: preview },
  { identity, actions, edit },
) {
  if (!edit || !isDeepStrictEqual(proposal, identity?.operationProposal)) return false
  if (automatic) {
    const { trials, ...window } = preview
    const { operationProposal, operations, textOperations, discovery, ...published } = identity
    if (
      edit !== true ||
      !isDeepStrictEqual(window, published) ||
      (proposal.kind === 'editor'
        ? operations !== undefined
        : textOperations !== undefined || discovery !== undefined)
    )
      return false
  }
  const verified = proposal.kind === 'editor' ? identity.textOperations : identity.operations
  if (!Array.isArray(verified) || !verified.length || !Array.isArray(actions)) return false
  const names = ['desktop_read', ...verified.map((o) => o?.name)]
  return (
    names.every((name) => typeof name === 'string' && /^desktop_[a-z0-9_]+$/.test(name)) &&
    unique(names) &&
    !proposal.controls.some((c) => names.includes(c.name)) &&
    isDeepStrictEqual(names.sort(), [...actions].sort())
  )
}

function matchesEffects(limit, { identity, actions, edit }) {
  const verified = identity?.effects?.operations
  if (!edit || !Array.isArray(verified) || !verified.length || verified.length > limit) return false
  const names = verified.map((o) => o?.name)
  return (
    names.every(
      (name) => typeof name === 'string' && /^desktop_effect_[a-z0-9_]{1,48}$/.test(name),
    ) &&
    unique(names) &&
    Array.isArray(actions) &&
    isDeepStrictEqual(['desktop_read', ...names].sort(), [...actions].sort())
  )
}

function matchesBatch({ suggestions, identity: observed }, { identity, actions, edit }) {
  if (!batch) {
    const { trials, ...window } = observed
    const { batch, suggestions, ...published } = identity ?? {}
    if (!isDeepStrictEqual(window, published)) return false
  }
  const names = suggestions.plans.map((p) => p.name)
  return (
    edit === true &&
    isDeepStrictEqual(suggestions, identity?.suggestions) &&
    Array.isArray(actions) &&
    isDeepStrictEqual([...actions].sort(), ['desktop_read', ...names].sort()) &&
    Array.isArray(identity.batch) &&
    identity.batch.length === names.length &&
    identity.batch.every((proof, i) => {
      const { kind, name, tools, result } = suggestions.plans[i]
      if (!batch)
        return (
          proof?.form?.name === name &&
          matchesFormProof(
            { inputs: tools.map((name) => ({ name })), output: { name: result } },
            proof.form,
          )
        )
      if (kind === 'form') return proof?.form?.name === name
      const operations = kind === 'effect' ? proof?.effects?.operations : proof?.operations
      return Array.isArray(operations) && operations.length === 1 && operations[0]?.name === name
    })
  )
}

function matchesForm(proposal, { identity, actions, edit }) {
  const result = identity?.form
  return (
    edit === true &&
    Array.isArray(actions) &&
    isDeepStrictEqual([...actions].sort(), ['desktop_read', result?.name].sort()) &&
    matchesFormProof(proposal, result)
  )
}

function matchesFormProof({ inputs, output, button }, result) {
  if (
    typeof result?.name !== 'string' ||
    !/^desktop_form_[a-z0-9_]{1,50}$/.test(result.name) ||
    result.channel !== output.name ||
    !Array.isArray(result.trials) ||
    result.trials.length !== 2 * (inputs.length + 2) ||
    !Array.isArray(result.plan?.steps)
  )
    return false
  const params = inputs.map((_, i) => result.plan.steps[i]?.input)
  if (
    !params.every(
      (s) =>
        typeof s === 'string' &&
        /^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(s) &&
        !(s in Object.prototype) &&
        s !== 'prototype',
    ) ||
    !unique(params)
  )
    return false
  const steps = inputs.map(({ name }, i) => ({ kind: 'value', tool: name, input: params[i] }))
  if (button) steps.push({ kind: 'fixed', tool: button.name })
  return isDeepStrictEqual(result.plan, { steps, digits: {} })
}

function effectField({ kind, min, max, value, disabled, selected }) {
  if (disabled || selected !== undefined) return false
  if (kind === 'range') {
    if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min >= max) return false
    return (
      value === undefined ||
      (typeof value === 'string' &&
        /^-?(?:0|[1-9]\d*)(?:\.0+)?$/.test(value) &&
        Number(value) >= min &&
        Number(value) <= max)
    )
  }
  return (kind === 'text' || kind === 'multiline') && (value === undefined || value === '')
}

function invalidSuggestion() {
  throw Error('建议与只读预览不符，已停止。请重新预览。')
}
function suggestedControl(item, candidates) {
  const candidate = candidates.find((c) => c.name === (usesPlans ? item : item?.name))
  if (!candidate) invalidSuggestion()
  const { name, title, control } = candidate
  const { groups = [], label } = control
  if (
    (!usesPlans && !isDeepStrictEqual(item, { name, title })) ||
    !/^desktop_[a-z0-9_]{1,55}$/.test(name) ||
    name === 'desktop_read' ||
    !Array.isArray(groups) ||
    ![...groups, label].every(suggestionLabel) ||
    title !== [...groups, label].join(' › ')
  )
    invalidSuggestion()
  return candidate
}
function suggestedControls({ controls, menu: root }, candidates) {
  if (!Array.isArray(controls) || controls.length < 2 || controls.length > 3) invalidSuggestion()
  return controls.map((item, i) => {
    const candidate = suggestedControl(item, candidates)
    const { control } = candidate
    const { kind, groups = [] } = control
    if (
      (i === 0 && controls.length === 3 && kind !== 'multiline') ||
      (i === 0 ? !effectField(control) : kind !== (root === null ? 'press' : 'menu')) ||
      (kind === 'menu' && groups[0] !== root)
    )
      invalidSuggestion()
    return candidate
  })
}

function formField(item, candidates, write) {
  const candidate = suggestedControl(item, candidates)
  const { name, control } = candidate
  const { kind, min, max } = control
  if (
    !/^desktop_set_[a-z0-9_]{1,51}$/.test(name) ||
    !['text', 'multiline', 'range'].includes(kind) ||
    (kind === 'range' && !(Number.isFinite(min) && Number.isFinite(max) && min < max)) ||
    (write && !effectField(control))
  )
    invalidSuggestion()
  return candidate
}

function suggestedForm(proposal, candidates) {
  const { inputs, output, button } = proposal ?? {}
  if (
    !Array.isArray(inputs) ||
    inputs.length < 1 ||
    inputs.length > 3 ||
    !isDeepStrictEqual(proposal, { inputs, output, ...(button !== undefined && { button }) })
  )
    invalidSuggestion()
  const chosen = inputs.map((item) => formField(item, candidates, true))
  const channel = formField(output, candidates, false)
  if (button !== undefined) {
    const submit = suggestedControl(button, candidates)
    if (submit.control.kind !== 'press' || !submit.name.startsWith('desktop_press_'))
      invalidSuggestion()
    chosen.push(submit)
  }
  if (!unique([...chosen, channel].map((c) => c.name))) invalidSuggestion()
  return { chosen, channel }
}

const keypadOperators = new Map([
  ['desktop_add', /^(?:\+|add|plus|加)$/i],
  ['desktop_subtract', /^(?:−|-|subtract|minus|减)$/i],
  ['desktop_multiply', /^(?:×|\*|multiply|乘以?)$/i],
  ['desktop_divide', /^(?:÷|∕|\/|divide|除以)$/i],
])
// Check the complete preview independently, including keys outside a
// proposed plan. Display the original captions even for spoken digits.
function keypadButtons(candidates) {
  const words = 'zero one two three four five six seven eight nine'.split(' ')
  const pad = new Map()
  for (const candidate of candidates) {
    const { kind, label, groups } = candidate.control
    if (kind !== 'press' || groups?.length || typeof label !== 'string') continue
    const index = words.indexOf(label.toLowerCase())
    let key = index < 0 ? label : String(index)
    if (/^(?:=|equals|result)$/i.test(label)) key = '='
    else if (!/^[0-9]$/.test(key)) key = [...keypadOperators].find(([, re]) => re.test(label))?.[0]
    if (!key) continue
    if (pad.has(key)) invalidSuggestion()
    pad.set(key, candidate)
  }
  const roles = new Set([...pad.values()].map((c) => c.control.role))
  if (roles.size !== 1 || ![...'0123456789'].every((k) => pad.has(k))) invalidSuggestion()
  return pad
}
function reviewPlan(plan, candidates) {
  const { kind, tools, name, result } = plan ?? {}
  if (
    !Array.isArray(tools) ||
    tools.length > 12 ||
    !tools.every((t) => typeof t === 'string') ||
    !unique(tools) ||
    typeof name !== 'string' ||
    !isDeepStrictEqual(plan, { kind, tools, name, ...(kind === 'form' && { result }) })
  )
    invalidSuggestion()
  const last = candidates.find((c) => c.name === tools.at(-1))?.control
  if (kind === 'form' && /^desktop_form_[a-z0-9_]{1,50}$/.test(name)) {
    const fields =
      last?.kind === 'press'
        ? { inputs: tools.slice(0, -1), button: tools.at(-1) }
        : { inputs: tools }
    return suggestedForm({ ...fields, output: result }, candidates)
  }
  if (kind === 'effect' && /^desktop_effect_[a-z0-9_]{1,48}$/.test(name)) {
    const root = last?.kind === 'menu' ? last.groups?.[0] : null
    if (root === null && tools.length !== 2) invalidSuggestion()
    return { chosen: suggestedControls({ controls: tools, menu: root }, candidates), root }
  }
  if (kind !== 'keypad' || tools.length !== 12) invalidSuggestion()
  const chosen = tools.map((t) => suggestedControl(t, candidates))
  const pad = keypadButtons(candidates)
  const expected = [...'0123456789', name, '=']
  if (
    !keypadOperators.has(name) ||
    !chosen.every((candidate, i) => candidate === pad.get(expected[i]))
  )
    invalidSuggestion()
  return { chosen }
}

function validSample(value, { kind, min, max }) {
  if (typeof value !== 'string' || !value.length || value.length > 512) return false
  if (kind === 'range')
    return /^(?:0|-?[1-9]\d*)$/.test(value) && Number(value) >= min && Number(value) <= max
  return !/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(
    kind === 'multiline' ? value.replace(/[\n\t]/g, '') : value,
  )
}

function readOnly(report) {
  return report.edit === false && isDeepStrictEqual(report.actions, ['desktop_read'])
}

function automaticReport(
  { pin, version, application, actions, edit, identity, ...extra },
  allowed = [],
) {
  return (
    digest(pin) &&
    (version === undefined || version === 1) &&
    (application === undefined || application === 'desktop') &&
    Object.keys(extra).every((key) => allowed.includes(key))
  )
}

// The router may nominate one existing approval flow. A route alone never
// authorizes trials, an additional menu or manual selection.
function reviewedRoute(preview, linux) {
  const { discovery, identity, operationProposal } = preview
  if (
    !readOnly(preview) ||
    !digest(identity?.approval) ||
    identity.image !== linuxImage ||
    !Array.isArray(identity.candidates) ||
    (identity.trials !== undefined && !isDeepStrictEqual(identity.trials, [])) ||
    Object.keys(identity).some(
      (key) =>
        key.endsWith('Proposal') ||
        key.endsWith('Evidence') ||
        ['operations', 'textOperations', 'batch', 'suggestions', 'discovery'].includes(key),
    )
  )
    invalidSuggestion()
  if (adjustment) {
    if (identity.menus !== undefined || !automaticReport(preview, [adjustment + 'Proposal']))
      invalidSuggestion()
    return { mode: adjustment, menus: [] }
  }
  const { mode, menus } = discovery ?? {}
  const proposal = new Map([
    ['operations', 'operationProposal'],
    ['fields', 'fieldProposal'],
    ...adjustments.map((name) => [name, name + 'Proposal']),
    ['document', 'documentProposal'],
  ]).get(mode)
  if (
    !automaticReport(preview, ['discovery', proposal]) ||
    !isDeepStrictEqual(discovery, { mode, menus }) ||
    (mode !== 'read' && (!proposal || !preview[proposal])) ||
    !Array.isArray(menus) ||
    menus.length > 1 ||
    (autoDocument && (menus.length || !['document', 'read'].includes(mode))) ||
    (mode === 'document' && !autoDocument && !linux && !menus.length) ||
    (menus.length && preview.documentProposal?.guard !== undefined) ||
    (!['read', 'document'].includes(mode) &&
      menus.length !== Number(operationProposal?.kind === 'editor')) ||
    (menus.length
      ? !suggestionLabel(menus[0]) ||
        /[\u2028\u2029]/u.test(menus[0]) ||
        !Array.isArray(identity.menus) ||
        !identity.menus.every(heading)
      : identity.menus !== undefined)
  )
    invalidSuggestion()
  return discovery
}

function checkSetting(item, candidates) {
  const { name, title, control } = suggestedControl(item?.name, candidates)
  const { kind, initial, samples } = item
  const press = control.kind === 'press'
  const tool = press ? name.replace(/^desktop_press_/, 'desktop_set_') : name
  if (
    !/^desktop_set_[a-z0-9_]{1,51}$/.test(tool) ||
    (press && (control.role !== 'TOGGLE_BUTTON' || candidates.some((c) => c.name === tool))) ||
    control.disabled ||
    control.selected !== undefined
  )
    invalidSuggestion()
  const expected = { name, title, tool, kind, initial, samples }
  if (kind === 'integer') {
    const { min, max } = control
    if (
      control.kind !== 'range' ||
      !Number.isSafeInteger(min) ||
      !Number.isSafeInteger(max) ||
      !Array.isArray(samples) ||
      samples.length !== 2 ||
      new Set([initial, ...samples]).size !== 3 ||
      ![initial, ...samples].every((n) => Number.isSafeInteger(n) && n >= min && n <= max)
    )
      invalidSuggestion()
    Object.assign(expected, { min, max })
  } else if (
    kind !== 'boolean' ||
    (!press && control.kind !== 'check') ||
    control.min !== undefined ||
    control.max !== undefined ||
    typeof initial !== 'boolean' ||
    !isDeepStrictEqual(samples, [!initial])
  )
    invalidSuggestion()
  if (!isDeepStrictEqual(item, expected)) invalidSuggestion()
}

function adjustmentButton(item, candidates) {
  const { name, title, control: c } = suggestedControl(item?.name, candidates)
  if (
    !isDeepStrictEqual(item, { name, title }) ||
    !/^desktop_press_[a-z0-9_]+$/.test(name) ||
    c.groups !== undefined ||
    c.disabled ||
    c.value !== undefined ||
    c.selected !== undefined ||
    !Array.isArray(c.path) ||
    !c.path.length ||
    c.path.length > (c.role === 'AXButton' ? 18 : 32) ||
    !c.path.every((i) => Number.isSafeInteger(i) && i >= 0) ||
    candidates.some(({ control }) => control !== c && isDeepStrictEqual(control.path, c.path))
  )
    invalidSuggestion()
  return c
}

function reviewStepper(proposal, candidates) {
  const { approval, title, initial, tool, increase, decrease } = proposal
  const pattern = /^(Increase|Decrease) ([A-Za-z][A-Za-z0-9]*(?: [A-Za-z0-9]+)*)$/i
  function button(item, direction) {
    const c = adjustmentButton(item, candidates)
    const match = pattern.exec(c.label)
    if (
      match?.[1].toLowerCase() !== direction ||
      match[2] !== title ||
      c.kind !== 'press' ||
      !['BUTTON', 'PUSH_BUTTON', 'AXButton'].includes(c.role)
    )
      invalidSuggestion()
    return c.path
  }
  const up = button(increase, 'increase')
  const down = button(decrease, 'decrease')
  if (
    !isDeepStrictEqual(proposal, { approval, title, tool, initial, increase, decrease }) ||
    title.length < 2 ||
    title.length > 32 ||
    tool !== 'desktop_set_' + title.toLowerCase().replaceAll(' ', '_') ||
    !Number.isSafeInteger(initial) ||
    candidates.some((c) => c.name === tool) ||
    candidates.filter((c) => pattern.test(c.control.label)).length !== 2 ||
    !isDeepStrictEqual(up.slice(0, -1), down.slice(0, -1))
  )
    invalidSuggestion()
  console.log('设置', pretty(title), '工具', pretty(tool), '当前值', initial)
  console.log(
    '增加',
    pretty(increase.title),
    pretty(increase.name),
    '减少',
    pretty(decrease.title),
    pretty(decrease.name),
  )
  console.log(
    '将在两个新实例中各试一次增增减减减减增增，核对步长并恢复初值。请确认这些操作无外部影响。',
  )
}

function reviewChoice(proposal, { candidates, approval: window }) {
  const { approval, title, tool, initial, options, stepper } = proposal
  if (
    !isDeepStrictEqual(proposal, {
      approval,
      title,
      tool,
      initial,
      options,
      ...(stepper && { stepper }),
    }) ||
    !Array.isArray(options) ||
    options.length < 2 ||
    options.length > 6
  )
    invalidSuggestion()
  const controls = options.map((option) => adjustmentButton(option, candidates))
  const { role } = controls[0]
  const toggle = role === 'TOGGLE_BUTTON'
  const groups = new Map()
  for (const { control: c } of candidates) {
    if (c.role !== 'TOGGLE_BUTTON' && c.kind !== 'radio') continue
    if (!Array.isArray(c.path)) invalidSuggestion()
    const key = JSON.stringify([c.role, c.path.slice(0, -1)])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(c)
  }
  const suffix = /^[A-Za-z0-9]+(?:[./-][A-Za-z0-9]+)? ([A-Za-z][A-Za-z0-9]{1,23})$/
  const labels = controls.map((c) => suffix.exec(c.label)?.[1])
  const common = labels.every((s) => s === labels[0]) ? labels[0] : undefined
  if (
    (toggle ? !common : !['RADIO_BUTTON', 'AXRadioButton'].includes(role)) ||
    controls.some((c) => c.kind !== (toggle ? 'press' : 'radio') || c.label.length > 64) ||
    !unique(controls.map((c) => c.label.normalize('NFKC').toLowerCase())) ||
    !isDeepStrictEqual(
      [controls],
      [...groups.values()].filter((group) => group.length > 1),
    ) ||
    !options.some((item) => initial === item.title) ||
    title !== (common ?? 'Option') ||
    tool !== 'desktop_select_' + title.toLowerCase() ||
    candidates.some((c) => c.name === tool)
  )
    invalidSuggestion()
  console.log('选择', pretty(title), '工具', pretty(tool), '当前值', pretty(initial))
  for (const item of options) console.log('选项', pretty(item.title), pretty(item.name))
  console.log('将在两个新实例中依次切换到其余各项，再恢复原选项。请确认操作无外部影响。')
  if (stepper) {
    if (!digest(stepper.approval) || [approval, window].includes(stepper.approval))
      invalidSuggestion()
    reviewStepper(stepper, candidates)
    console.log('每轮还会切换到首个非初始选项、增加一步、恢复原选项、减少一步，核对两项互不影响。')
  }
}

function reviewSettings(settingsProposal, candidates) {
  const { approval, controls } = settingsProposal
  if (
    !isDeepStrictEqual(settingsProposal, { approval, controls }) ||
    !Array.isArray(controls) ||
    !controls.length ||
    controls.length > 8
  )
    invalidSuggestion()
  for (const item of controls) checkSetting(item, candidates)
  if (!unique(controls.map((item) => item.tool))) invalidSuggestion()
  for (const { title, tool, initial, samples, kind, min, max } of controls)
    console.log(
      '设置',
      pretty(title),
      '工具',
      pretty(tool),
      ...(kind === 'integer' ? ['整数范围', min, '至', max] : ['开关']),
      '当前值',
      initial,
      '试验值',
      pretty(samples),
    )
  console.log(
    '会在新实例中逐项改变设置并恢复初始值，重复两轮。请确认各项都能安全试写，且无外部影响。',
  )
}

async function approveAdjustment(preview, mode) {
  const proposal = preview[mode + 'Proposal']
  if (proposal === null) {
    console.log('未找到可单独试验的设置，已保留只读服务。')
    return { scope: [] }
  }
  const { identity } = preview
  const approval = proposal?.approval
  if (!digest(identity.initial) || !digest(approval) || approval === identity.approval)
    invalidSuggestion()
  if (mode === 'choice') reviewChoice(proposal, identity)
  else if (mode === 'stepper') reviewStepper(proposal, identity.candidates)
  else reviewSettings(proposal, identity.candidates)
  if (!(await confirmTrials())) return { scope: [] }
  return {
    scope: [
      '--discover-' + mode,
      '--approve-' + mode,
      approval,
      '--confirm-edit',
      '--confirm-trials',
    ],
  }
}

function matchesStepper({ initial }, evidence, start) {
  const { step, min, max, states } = evidence ?? {}
  return (
    isDeepStrictEqual(evidence, { repeats: 2, step, min, max, states }) &&
    Number.isSafeInteger(step) &&
    step > 0 &&
    Number.isSafeInteger(min) &&
    min === initial - 12 * step &&
    Number.isSafeInteger(max) &&
    max === initial + 12 * step &&
    Number.isSafeInteger(max - min) &&
    Array.isArray(states) &&
    states.length === 9 &&
    states.every(digest) &&
    // The approved sequence visits offsets 0, 1, 2, 1, 0, -1, -2, -1, 0.
    new Set(states).size === 5 &&
    states[0] === start &&
    states[4] === start &&
    states[8] === start &&
    states[1] === states[3] &&
    states[5] === states[7]
  )
}

function matchesChoice({ tool, options, stepper }, evidence, window, published, actions) {
  const { states, combined } = evidence ?? {}
  const { stepperProposal, stepperEvidence, ...view } = published
  const start = window.initial
  if (
    !isDeepStrictEqual(view, window) ||
    !isDeepStrictEqual(stepperProposal, stepper) ||
    !isDeepStrictEqual(actions, ['desktop_read', tool, ...(stepper ? [stepper.tool] : [])]) ||
    !isDeepStrictEqual(evidence, { repeats: 2, states, ...(stepper && { combined }) }) ||
    !Array.isArray(states) ||
    states.length !== options.length + 1 ||
    !states.every(digest) ||
    states[0] !== start ||
    states.at(-1) !== start ||
    new Set(states).size !== options.length
  )
    return false
  if (!stepper) return stepperEvidence === undefined
  if (!matchesStepper(stepper, stepperEvidence, start)) return false
  const mixed = combined?.[2]
  const numeric = stepperEvidence.states
  // Only the restored window may occur in both single-setting trials.
  return (
    new Set([...states, ...numeric]).size === options.length + 4 &&
    digest(mixed) &&
    !states.includes(mixed) &&
    !numeric.includes(mixed) &&
    isDeepStrictEqual(combined, [start, states[1], mixed, numeric[1], start])
  )
}

function matchesAdjustment(preview, { identity, edit, actions }, mode) {
  const { trials: ignored, ...window } = preview.identity
  const { [mode + 'Proposal']: proposal, [mode + 'Evidence']: evidence, ...published } = identity
  if (edit !== true || !isDeepStrictEqual(proposal, preview[mode + 'Proposal'])) return false
  if (mode === 'choice') return matchesChoice(proposal, evidence, window, published, actions)
  if (!isDeepStrictEqual(window, published)) return false
  if (mode === 'stepper')
    return (
      isDeepStrictEqual(actions, ['desktop_read', proposal.tool]) &&
      matchesStepper(proposal, evidence, window.initial)
    )
  const { trials } = evidence ?? {}
  const { controls } = proposal
  return (
    isDeepStrictEqual(actions, ['desktop_read', ...controls.map((c) => c.tool)]) &&
    isDeepStrictEqual(evidence, { repeats: 2, trials }) &&
    Array.isArray(trials) &&
    trials.length === controls.length &&
    trials.every((trial, i) => {
      const { tool, initial, samples } = controls[i]
      const states = trial?.states
      return (
        isDeepStrictEqual(trial, { tool, initial, samples, states }) &&
        Array.isArray(states) &&
        states.length === samples.length + 2 &&
        states.every(digest) &&
        states[0] === window.initial &&
        states.at(-1) === window.initial &&
        new Set(states).size === states.length - 1
      )
    })
  )
}

function documentGuard(candidates, documentName, statusLines) {
  if (
    candidates.length < 2 ||
    candidates.length > 5 ||
    !Number.isInteger(statusLines) ||
    statusLines < 1 ||
    statusLines > 4
  )
    invalidSuggestion()
  const fields = candidates
    .filter((c) => c.name !== documentName)
    .map((c) => {
      const { name, title, control } = formField(c.name, candidates, true)
      if (control.kind !== 'text' || !['TEXT', 'ENTRY'].includes(control.role)) invalidSuggestion()
      return { name, title }
    })
  return { fields, statusLines, sample: 'A2m Sample\nLine 2' }
}

// Use the verifier shipped next to the generator, never a report or app path.
const documentVerifier = () => import(new URL('./live/desktop-document.js', pathToFileURL(cli)))

async function approveDocument({ identity, documentProposal }, linux) {
  const fields = identity.candidates.filter((c) => c.control.kind !== 'menu')
  const { name, title, control } = formField(documentProposal.name, fields, true)
  const sample = 'A2m Sample'
  const proposed = documentProposal.guard
  let guard
  if (proposed?.header !== undefined) {
    if (!linux || identity.menus !== undefined) invalidSuggestion()
    const { headerGuard } = await documentVerifier()
    guard = headerGuard(identity.candidates, proposed.header, identity.initial)
    if (!guard) invalidSuggestion()
  } else if (proposed !== undefined) {
    guard = documentGuard(identity.candidates, name, proposed?.statusLines)
  }
  if (
    (!guard && fields.length !== 1) ||
    control.kind !== 'multiline' ||
    (automatic && identity.menus === undefined && !['TEXT', 'ENTRY'].includes(control.role)) ||
    !digest(identity.initial) ||
    !isDeepStrictEqual(documentProposal, { name, title, sample, ...(guard && { guard }) })
  )
    invalidSuggestion()
  console.log('仅试写空白文档', pretty(title), pretty(name), '样本', pretty(sample))
  if (guard) {
    console.log('共试写两轮，每轮依次写入上面的样本和第二份样本', pretty(guard.sample))
    if (guard.header) {
      console.log(
        '仅核对标题栏和文档名，以下按钮不会点击或对外公开',
        pretty(guard.header.buttons.map((b) => b.label)),
      )
    } else {
      console.log('辅助框和', guard.statusLines, '行状态只做校验，不对外公开。')
      for (const field of guard.fields)
        console.log('辅助框', pretty(field.title), pretty(field.name))
    }
  }
  console.log('将用新实例重复试写，不点菜单，不保存。仅在可安全试写时继续。')
  if (!(await confirmTrials())) return { scope: [] }
  const grant = guard
    ? ['--auto-document', '--approve-document', identity.approval]
    : ['--approve-visible', identity.approval, '--allow-tool', name]
  return { scope: [...grant, '--confirm-edit', '--confirm-trials'] }
}

function matchesDocumentEvidence(guard, evidence, before, after) {
  if (!guard) return evidence === undefined
  const { second, status } = evidence ?? {}
  const { slot, pattern } = status ?? {}
  return (
    digest(second) &&
    second !== before &&
    second !== after &&
    Number.isInteger(slot) &&
    slot >= 0 &&
    slot <= 4095 &&
    digest(pattern) &&
    isDeepStrictEqual(evidence, { guard, repeats: 2, second, status: { slot, pattern } })
  )
}

async function matchesDocument(
  { identity: preview, documentProposal: { name, sample, guard } },
  { identity, edit, actions },
) {
  const { trials: ignored, ...window } = preview
  const { trials, documentEvidence, ...published } = identity
  if (
    edit !== true ||
    !isDeepStrictEqual(actions, ['desktop_read', name]) ||
    !isDeepStrictEqual(window, published)
  )
    return false
  if (guard?.header) {
    try {
      const { documentProof } = await documentVerifier()
      return isDeepStrictEqual(documentProof(identity, name).documentEvidence.guard, guard)
    } catch {
      return false
    }
  }
  const { before, after, revealed } = trials?.[0] ?? {}
  return (
    before === window.initial &&
    digest(after) &&
    after !== before &&
    Array.isArray(revealed) &&
    (guard ? revealed.length === 0 : revealed.every((s) => typeof s === 'string')) &&
    matchesDocumentEvidence(guard, documentEvidence, before, after) &&
    isDeepStrictEqual(trials, [{ name, sample, before, after, changed: true, revealed }])
  )
}

async function approveFields({ fieldProposal, identity, suggestions, fieldEvidence }) {
  if (
    !digest(identity.approval) ||
    identity.menus !== undefined ||
    (identity.trials !== undefined && !isDeepStrictEqual(identity.trials, [])) ||
    identity.suggestions !== undefined ||
    identity.batch !== undefined ||
    suggestions !== undefined ||
    fieldEvidence !== undefined
  )
    invalidSuggestion()
  if (fieldProposal === null) {
    console.log('没有可独立试验的字段，已保留只读服务。')
    return { scope: [] }
  }
  const { approval, inputs, outputs, passive } = fieldProposal ?? {}
  if (
    !digest(approval) ||
    approval === identity.approval ||
    !isDeepStrictEqual(fieldProposal, { approval, inputs, outputs, ...(passive && { passive }) })
  )
    invalidSuggestion()
  for (const [fields, write] of [
    [inputs, true],
    [outputs, false],
  ]) {
    if (!Array.isArray(fields) || !fields.length || fields.length > (write ? 8 : 16))
      invalidSuggestion()
    for (const item of fields) {
      const { name, title, control } = formField(item?.name, identity.candidates, write)
      const samples = item.samples
      if (
        !isDeepStrictEqual(item, { name, title, ...(write && { samples }) }) ||
        (write &&
          (!Array.isArray(samples) ||
            samples.length !== 3 ||
            !samples.every((s) => validSample(s, control)) ||
            !unique(samples)))
      )
        invalidSuggestion()
    }
    if (!unique(fields.map((f) => f.name))) invalidSuggestion()
  }
  if (!inputs.every((i) => outputs.some((o) => i.name === o.name))) invalidSuggestion()
  if (passive !== undefined) {
    if (!Array.isArray(passive) || !passive.length || passive.length > 8) invalidSuggestion()
    const taken = new Set(identity.candidates.map((c) => c.title.normalize('NFC')))
    let total = outputs.length
    for (const item of passive) {
      const { title, count } = item ?? {}
      if (
        !isDeepStrictEqual(item, { title, count }) ||
        typeof title !== 'string' ||
        !title.trim() ||
        title.length > 864 ||
        /[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(title) ||
        taken.has(title.normalize('NFC')) ||
        !Number.isInteger(count) ||
        count < 2
      )
        invalidSuggestion()
      total += count
      if (total > 16) invalidSuggestion()
      taken.add(title.normalize('NFC'))
    }
    for (const { title, count } of passive)
      console.log(
        '允许同步变化的同名文本框',
        pretty(title),
        count,
        '个，仅观察，不会写入或用作结果。',
      )
  }
  console.log(
    '将在临时实例中反复写入以下字段。每行列出三个试写值。末轮可能根据前两轮的回读调整写入顺序。',
  )
  for (const { title, samples } of inputs) console.log('试写', pretty(title), pretty(samples))
  console.log('可能读取的结果字段', pretty(outputs.map((o) => o.title)))
  console.log('仅在可反复试写且无外部影响时继续。此次探索只生成只读服务。')
  if ((await prompt('输入 PROBE 授权试写，直接回车保留只读预览。')) !== 'PROBE')
    return { scope: [] }
  return {
    probe: [
      '--discover-fields',
      '--approve-fields',
      approval,
      '--confirm-edit',
      '--confirm-trials',
    ],
  }
}

function matchesProbe(view, probe) {
  const { inputs, outputs } = view.fieldProposal
  const { trials, repeats } = probe.fieldEvidence ?? {}
  const observed = new Set(outputs.map((o) => o.name))
  return (
    readOnly(probe) &&
    isDeepStrictEqual(view.identity, probe.identity) &&
    isDeepStrictEqual(view.fieldProposal, probe.fieldProposal) &&
    (probe.suggestions === null || Array.isArray(probe.suggestions?.plans)) &&
    repeats === 2 &&
    Array.isArray(trials) &&
    trials.length === 3 * inputs.length &&
    inputs.every(({ name, samples }) => {
      const recorded = trials.filter((t) => t?.tool === name)
      return (
        recorded.length === 3 &&
        recorded.every(
          ({ input, before, after, changed, echoes }) =>
            samples.includes(input) &&
            digest(before) &&
            digest(after) &&
            before !== after &&
            Array.isArray(changed) &&
            changed.every((f) => f !== name && observed.has(f)) &&
            Array.isArray(echoes) &&
            echoes.every((f) => changed.includes(f)),
        )
      )
    })
  )
}

async function approveBatch({ suggestions, identity, fieldProposal }, file) {
  const { approval, menus, plans } = suggestions
  if (
    !digest(identity.approval) ||
    !digest(approval) ||
    approval === identity.approval ||
    !isDeepStrictEqual(suggestions, { approval, menus, plans }) ||
    !Array.isArray(plans) ||
    !plans.length ||
    plans.length > 4 ||
    (batch && plans.length !== goals.length) ||
    !Array.isArray(menus) ||
    (!menus.length && identity.menus !== undefined)
  )
    invalidSuggestion()
  const reviewed = plans.map((plan) => reviewPlan(plan, identity.candidates))
  const used = [...new Set(reviewed.map((r) => r.root).filter(Boolean))]
  if (
    !batch &&
    (approval === fieldProposal.approval ||
      !plans.every(
        (p) =>
          p.kind === 'form' &&
          p.tools.every((t) => fieldProposal.inputs.some((i) => i.name === t)) &&
          fieldProposal.outputs.some((o) => o.name === p.result),
      ))
  )
    invalidSuggestion()
  if (
    !isDeepStrictEqual(used, menus) ||
    !unique(plans.map((p) => p.name)) ||
    new Set(plans.flatMap((p) => p.tools)).size > 16
  )
    invalidSuggestion()
  reviewed.forEach(({ chosen, channel, root }, i) => {
    if (!batch) console.log('候选表单', i + 1, pretty(plans[i].name))
    else console.log('目标', i + 1, pretty(goals[i]), '拟生成', pretty(plans[i].name))
    if (channel) showForm(chosen, channel)
    else if (plans[i].kind === 'effect') showEffect(chosen, root)
    else
      console.log(
        '可用数字键、运算键和等号',
        pretty(chosen.map((c) => c.title)),
        '按等号后读取显示结果。',
      )
  })
  console.log(
    '仅在全部操作都可反复执行且无外部影响时继续。将用合成输入逐项试验，结果可重复不能保证业务含义正确。',
  )
  if (!(await confirmTrials())) return { scope: [] }
  return {
    scope: [
      '--apply-suggestions',
      file,
      '--approve-suggestions',
      approval,
      '--confirm-edit',
      '--confirm-trials',
    ],
  }
}

async function chooseControls(preview, linux, file, route) {
  const { identity, taskProposal, operationProposal, effectProposal, formProposal } = preview
  const { approval, candidates, menus: roots } = identity
  if ((suggesting || discoverFields) && !readOnly(preview)) throw Error('需要只读预览，已停止。')
  if (suggesting) {
    if (
      (form && roots !== undefined) ||
      [preview.suggestions, effectProposal, formProposal].filter((p) => p !== undefined).length !==
        1
    )
      invalidSuggestion()
    const proposed = batch ? preview.suggestions : form ? formProposal : effectProposal
    if (proposed === null) {
      console.log('未找到符合目标的控件，已保留只读服务。')
      return { scope: [] }
    }
    if (
      !batch &&
      !form &&
      (!effectProposal ||
        !isDeepStrictEqual(effectProposal, {
          menu: effectProposal.menu,
          controls: effectProposal.controls,
        }) ||
        (effectProposal.menu !== null && !suggestionLabel(effectProposal.menu)))
    )
      throw Error('模型建议格式无效，已停止。')
  }
  const requested = batch
    ? preview.suggestions?.menus
    : suggesting && effectProposal?.menu
      ? [effectProposal.menu]
      : (route?.menus ?? menu)
  if (
    batch &&
    (!Array.isArray(requested) || !requested.every(suggestionLabel) || !unique(requested))
  )
    invalidSuggestion()
  if (
    (menus || requested.length) &&
    (!Array.isArray(roots) || !unique(roots) || requested.some((s) => !roots.includes(s)))
  )
    throw Error(
      suggesting
        ? '建议的菜单与只读预览不符，已停止。'
        : '预览未能唯一确认所选顶层菜单，请先用 --menus 检查名称。',
    )
  if (
    !unique(candidates.map((c) => c.name)) ||
    !unique(candidates.map((c) => c.title || c.control.label))
  )
    throw Error('预览中存在重复的工具名或控件路径，请重新检查。')
  for (const { title, control } of candidates) {
    if (control.kind !== 'menu') continue
    const groups = control.groups ?? []
    if (
      (route && (!Array.isArray(groups) || ![...groups, control.label].every(suggestionLabel))) ||
      !requested.includes(groups[0]) ||
      title !== [...groups, control.label].join(' › ')
    )
      throw Error('菜单项目与授权路径不符。')
  }
  if (route?.menus.length) console.log('本次只读预览已查看菜单', pretty(route.menus[0]))
  if (route?.mode === 'read') {
    console.log(
      '没有可自动推荐的试验，已保留只读服务。如需自行选择控件，可改用 --window 重新预览。',
    )
    return { scope: [] }
  }
  if (adjustments.includes(route?.mode)) return approveAdjustment(preview, route.mode)
  if (route?.mode === 'document') return approveDocument(preview, linux)
  if (discoverFields || route?.mode === 'fields') return approveFields(preview)
  if (batch) return approveBatch(preview, file)
  if (form) {
    const { chosen, channel } = suggestedForm(formProposal, candidates)
    return approveControls(approval, chosen, linux, { channel })
  }
  if (suggesting) {
    const chosen = suggestedControls(effectProposal, candidates)
    return approveControls(approval, chosen, linux, { suggestedMenu: effectProposal.menu })
  }
  if (discoverOperations || route?.mode === 'operations')
    return chooseOperations(checkProposal(operationProposal, identity))
  const proposal = discoverTask ? checkProposal(taskProposal, identity) : undefined
  if (roots) {
    console.log('可用顶层菜单', pretty(roots))
    if (roots.length && !menu.length) console.log('可用 --menu <名称> 重新预览指定菜单的项目。')
  }
  if (!candidates.length) return { scope: [] }
  candidates.forEach(({ title, control, name }, i) =>
    console.log(
      i + 1,
      pretty(title || control.label),
      /^[a-z]+$/.test(control.kind) ? control.kind : pretty(control.kind),
      ...(discoverEffects && control.kind === 'range' && effectField(control)
        ? [control.min, '至', control.max]
        : []),
      ...(task ? [pretty(name)] : []),
    ),
  )
  let instruction = '输入允许 AI 使用的控件编号'
  if (task) {
    console.log('任务示范文件', pretty(taskFile))
    console.log(
      discoverTask
        ? '本次示范只有输入和期望结果。请选择允许反复组合试验的控件，顺序不限。'
        : '只选示范用到的控件，每个选一次。按示范中的步骤执行。',
    )
    console.log('成功后仅开放任务和读取工具。')
    instruction = '输入 1 至 16 个不重复的编号，支持 press、menu、text、multiline 和 range'
  } else if (discoverEffects) {
    console.log('选一个空白文本框（text 或 multiline）或有上下限的整数控件（range）。')
    console.log('再选 1 至 5 个按钮（press）或菜单命令（menu）。菜单需先用 --menu 指定。')
    instruction = '输入 2 至 6 个不重复的编号，顺序不限'
  } else if (textFlag) {
    if (discoverText) {
      console.log('选择一个空白多行编辑器（multiline）和 1 至 6 个允许试验的菜单命令（menu）。')
      instruction = '输入 2 至 7 个不重复的编号，顺序不限'
    } else {
      console.log(
        '选择空白多行编辑器（multiline），可选全选命令（menu），最后选择编辑命令（menu）。',
      )
      instruction = '按执行顺序输入 2 或 3 个编号'
    }
    console.log('成功后只开放合成的文本变换工具和读取工具。可通过 MCP 资源取回 UTF-8 结果。')
  } else {
    console.log('所选控件将在每次连接时允许实际操作，可能产生外部影响。')
    if (linux) console.log('试验按输入的编号顺序执行。前一个动作可能改变后续控件的状态。')
  }
  const suggest = proposal ? '也可输入 AUTO 查看建议后再确认。' : ''
  const selection = await prompt(instruction + '，用空格隔开。' + suggest + '直接回车仅供读取。')
  if (!selection) return { scope: [] }
  const auto = selection === 'AUTO' ? proposal : undefined
  const numbers = selection.split(/[\s,，]+/)
  const chosen =
    auto?.chosen ??
    [...new Set(numbers)].map((n) => {
      const item = candidates[Number(n) - 1]
      if (!/^[1-9][0-9]?$/.test(n) || !item?.name) throw Error('控件编号无效。只读预览已保留。')
      return item
    })
  if (task) {
    if (
      (!auto && chosen.length !== numbers.length) ||
      chosen.some(({ control }) => !taskKinds.includes(control.kind))
    )
      throw Error('请按提示选择不重复的任务控件。只读预览已保留。')
  } else if (discoverEffects) {
    if (chosen.length !== numbers.length) throw Error('请勿重复选择控件。只读预览已保留。')
  } else if (textFlag) {
    const editors = chosen.filter(({ control }) => control.kind === 'multiline')
    const commands = chosen.filter(({ control }) => control.kind === 'menu')
    if (
      chosen.length !== numbers.length ||
      editors.length !== 1 ||
      (editors[0].control.value ?? '') !== '' ||
      commands.length !== chosen.length - 1 ||
      commands.length < 1 ||
      commands.length > (discoverText ? 6 : 2) ||
      (learnText && chosen[0] !== editors[0])
    )
      throw Error('请按提示选择一个空白多行编辑器和不重复的菜单命令。只读预览已保留。')
  }
  return approveControls(approval, chosen, linux, { auto })
}

function showSuggestedControl(role, { title, name, control }) {
  console.log(
    role,
    pretty(title),
    pretty(name),
    control.kind,
    ...(control.kind === 'range' ? [control.min, '至', control.max] : []),
  )
}

function showForm(chosen, channel) {
  chosen.forEach((item, i) =>
    showSuggestedControl(item.control.kind === 'press' ? '最后按下' : '写入字段 ' + (i + 1), item),
  )
  showSuggestedControl('本项只读结果字段', channel)
}

function showEffect(chosen, root) {
  if (root) console.log('读取菜单', pretty(root))
  chosen.forEach((item, i) =>
    showSuggestedControl(
      i === 0 ? '字段' : i === chosen.length - 1 ? '目标命令' : '候选全选命令',
      item,
    ),
  )
  console.log('结果回读同一字段', pretty(chosen[0].title))
}

async function confirmTrials() {
  return (await prompt('输入 TRIAL 确认试验，直接回车保留只读预览并退出。')) === 'TRIAL'
}

async function approveControls(approval, chosen, linux, { auto, suggestedMenu, channel }) {
  if (!digest(approval)) throw Error('缺少窗口预览摘要。只读预览已保留。')
  if (effects) {
    const fields = chosen.filter(({ control }) => !['menu', 'press'].includes(control.kind))
    if (
      chosen.length < 2 ||
      chosen.length > 6 ||
      !unique(chosen.map(({ name }) => name)) ||
      chosen.some(
        ({ name }) => !/^desktop_[a-z0-9_]{1,55}$/.test(name) || name === 'desktop_read',
      ) ||
      fields.length !== 1 ||
      !effectField(fields[0].control)
    )
      throw Error('请选一个空白文本框或有界整数控件和 1 至 5 个不同命令。只读预览已保留。')
  }
  const scope = auto
    ? ['--confirm-edit', '--approve-task', auto.approval]
    : [
        ...(suggestedMenu ? ['--menu=' + suggestedMenu] : []),
        '--confirm-edit',
        '--approve-visible',
        approval,
        ...chosen.flatMap((c) => ['--allow-tool', c.name]),
      ]
  if (task || effects || form || linux || chosen.some(({ control }) => control.kind === 'menu')) {
    if (chosen.length > 16) throw Error('一次最多试验 16 个控件。只读预览已保留。')
    if (suggesting) console.log('本机模型建议以下授权范围，请逐项核对。')
    if (task) {
      if (auto) showProposal(auto)
      console.log('请仅使用非敏感的合成数据。示范和留出样本会以明文保存在服务目录。')
      if (discoverTask) {
        console.log('程序会反复重组所有选中控件，可能把任意输入参数填入任意选中字段。')
        console.log(
          '请确认每个控件都允许反复试验且没有外部副作用。留出样本仅在搜索结束后用于验证。',
        )
      }
      console.log(
        (discoverTask ? '' : '训练示范和留出验证都会执行两轮。') +
          '每次试验和后续任务调用都使用新的应用进程。',
      )
    } else if (form) {
      showForm(chosen, channel)
      console.log('将按上述顺序反复试验合成输入，结果字段只读。请确认写入和按键均无外部影响。')
      console.log('试验只验证结果可重复，不能保证业务计算正确。')
    } else if (effects) {
      if (suggesting) showEffect(chosen, suggestedMenu)
      console.log(
        '将反复填入合成样本，执行所选命令并回读同一字段。只选无外部影响、可反复执行的命令。',
      )
      console.log('只发布能重复改变该字段的操作和读取工具。试验只验证可重复性，不推断业务含义。')
    } else if (discoverText)
      console.log(
        '将用合成样本自动探索，重新组合所选动作，可能重复调用。请仅授权无外部影响的临时新实例。',
      )
    else if (learnText)
      console.log(
        '将在新启动的应用中用两个样本试验，遇到大小写转换会加测全大写和全小写原文，学习白名单内的文本变换。',
      )
    else if (linux) console.log('Linux 可写工具需要试验。将按以下顺序真实执行两轮全部所选动作。')
    else console.log('所选菜单项需要试验。将在应用内真实执行两轮所选动作，并重新启动应用两次。')
    if (!suggesting)
      console.log(
        '请仅在获准试用且无外部影响的应用中继续。所选动作',
        pretty(chosen.map((c) => c.title || c.control.label)),
      )
    if (!(await confirmTrials())) return suggesting ? { scope: [] } : undefined
    scope.push('--confirm-trials')
    if (form) scope.push('--discover-form', channel.name)
    if (effects) scope.push('--discover-effects')
    if (textFlag) scope.push(textFlag)
    if (task) scope.push(taskFlag, taskFile)
  }
  return {
    scope,
    taskApproval: auto?.approval,
    effectLimit: effects ? chosen.length - 1 : undefined,
  }
}

async function run() {
  const input = command.args[0]
  if (
    autoFlag &&
    ((automatic && autoDocument) ||
      window ||
      menus ||
      menu.length ||
      task ||
      textFlag ||
      discoverFields ||
      adjustment ||
      discoverOperations ||
      discoverEffects ||
      suggesting ||
      endpoint !== undefined ||
      model !== undefined)
  )
    throw Error(autoFlag + ' 仅用于桌面，不能同时指定窗口、菜单、模型选项或其他学习和探索模式。')
  if (
    (discoverFields || adjustment) &&
    ([discoverFields, ...Object.values(adjustmentFlags)].filter(Boolean).length > 1 ||
      suggesting ||
      endpoint !== undefined ||
      model !== undefined ||
      menu.length ||
      menus ||
      discoverEffects ||
      discoverOperations ||
      task ||
      textFlag)
  )
    throw Error(
      '--discover-' +
        (adjustment ?? 'fields') +
        ' 无需模型，不能与菜单、模型选项或其他学习和探索模式同时使用。',
    )
  if (suggesting || endpoint !== undefined || model !== undefined) {
    if ([batch, form, suggestEffects !== undefined].filter(Boolean).length > 1)
      throw Error('--suggest、--suggest-form 和 --suggest-effects 只能选择一种。')
    if (
      goals.length > 4 ||
      !unique(goals.map((g) => g.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ')))
    )
      throw Error('--suggest 最多指定 4 项不同的目标。')
    if (![...suggestionGoals, endpoint, model].every((s) => s?.trim()))
      throw Error('请同时提供非空的目标、--endpoint 和 --model。')
    const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/?$/.exec(endpoint)
    if (!port || Number(port[1]) > 65535) throw Error('--endpoint 仅支持 http://127.0.0.1:端口。')
    if (menu.length || menus || discoverEffects || discoverOperations || task || textFlag)
      throw Error(suggestionFlag + ' 不能与手选菜单或其他学习和探索模式同时使用。')
  }
  if (discoverEffects && (task || textFlag || menus || discoverOperations))
    throw Error('--discover-effects 不能与 --menus 或其他学习和探索模式同时使用。')
  if (discoverOperations && (task || textFlag || menus))
    throw Error('--discover-operations 不能与 --menus 或其他学习和探索模式同时使用。')
  if (learnText && discoverText) throw Error('--learn-text 与 --discover-text 不能同时使用。')
  if (learnTask !== undefined && discoverTask !== undefined)
    throw Error('--learn-task 与 --discover-task 不能同时使用。')
  if (task && textFlag) throw Error(taskFlag + ' 不能与 ' + textFlag + ' 同时使用。')
  if (task && !taskFile.trim()) throw Error(taskFlag + ' 需要指定 JSON 示范文件。')
  if (textFlag && !menu.length) throw Error(textFlag + ' 需要先用 --menu 指定桌面应用菜单。')
  const container = linuxImage !== undefined
  if (container) {
    if (!/^sha256:[a-f0-9]{64}$/.test(linuxImage))
      throw Error('--linux-image 需要 sha256: 后接 64 位小写十六进制的完整镜像 ID。')
    if (!linuxPath.test(input) || /\.(app|html)$/i.test(input))
      throw Error('--linux-image 仅适用于镜像内 /usr/bin 下的 Linux 程序。')
  }
  // The container's executable path has no relationship to the host filesystem.
  const target = container ? input : realpathSync(input)
  const imageGrant = container ? ['--linux-image', linuxImage] : []
  const linux =
    container ||
    (process.platform === 'linux' && !target.endsWith('.html') && linuxPath.test(input))
  const mac = !linux && target.endsWith('.app') && statSync(target).isDirectory()
  const desktop = mac || linux
  if (!desktop && !target.endsWith('.html'))
    throw Error('请选择 .app、/usr/bin 下的 Linux 程序或本机 HTML 入口。')
  if (desktop && (page.length || asset.length || headless))
    throw Error('附页、网页资源和后台模式仅适用于 HTML。')
  if (!desktop && windowOnly) throw Error('--window、菜单、任务和操作探索选项仅适用于桌面应用。')
  if (menus && menu.length) throw Error('--menus 与 --menu 不能同时使用。')
  if (menu.length > 6 || !unique(menu) || !menu.every(heading))
    throw Error('请指定最多 6 个完整且不重复的顶层菜单名称。')
  if (linux && !container) checkLinuxProgram(input, target)
  const mode = mac && !windowOnly ? await chooseInterface(target) : 'window'
  if (!mode) return
  const native = Array.isArray(mode)
  if (!native) {
    if (container) {
      console.log('请核对要授权的本机镜像', linuxImage)
      console.log('镜像内应用', pretty(target))
      console.log('仅使用已安装的可信镜像。容器断网运行，不挂载宿主目录，不拉取镜像。')
    } else console.log('将启动并读取', pretty(target))
    if (linux) {
      console.log('将在新的 Xvfb 虚拟显示和独立 D-Bus 会话中启动程序，不读取宿主桌面。')
      if (!container)
        console.log(
          '仅使用可信程序和非敏感测试数据。临时目录不提供安全沙箱，程序仍可能访问文件或联网。',
        )
    } else if (mac)
      console.log('只选可信应用。启动可能联网、恢复数据或更改偏好。没有系统沙箱。请先退出应用。')
    else console.log('请使用可信、允许执行和查看的非敏感离线网页。打开时可能执行页面脚本。')
    if (page.length) console.log('允许访问的附页', pretty(page))
    if (asset.length) console.log('允许载入的资源', pretty(asset))
    if (menu.length) console.log('允许读取项目的菜单', pretty(menu))
    else if (menus) console.log('只列出顶层菜单名称，不展开菜单。')
    if (automatic)
      console.log(
        '自动只读预览会重启应用，读取窗口和顶层菜单名称，至多查看一个编辑菜单的项目。无需模型或示范，另行确认后才会试写。',
      )
    if (autoDocument) console.log('只读预览只查找唯一的空白文档，不读取菜单。另行确认后才会试写。')
    if (discoverTask) {
      console.log('只读预览将在本机读取示范文件', pretty(discoverTask))
      console.log('预览期间不会将示范发送给应用，也不会写入只读服务。')
    }
    if (discoverOperations)
      console.log('只读预览将根据可见控件推荐操作，无需示范文件。确认建议后才会试验。')
    if (discoverEffects)
      console.log('无需示范文件。只读预览后请核对字段与命令，另行确认后才会反复试验。')
    if (discoverFields)
      console.log(
        '只读预览将列出可试写的字段与样本。无需模型，不读取菜单或点击按钮。另行授权后才会试写和生成工具。',
      )
    if (discoverSettings)
      console.log(
        '只读预览将列出各项设置的当前值和试验值。无需模型，不读取菜单。另行确认后才会逐项试写并恢复。',
      )
    if (discoverStepper)
      console.log('只读预览将核对一对增减按钮和当前读数。不读取菜单，另行确认后才会试按。')
    if (discoverChoice)
      console.log('只读预览将列出互斥选项和可用的增减按钮。不读取菜单，另行确认后才会试按。')
    if (suggesting) {
      console.log(
        '本机模型',
        pretty(model),
        pretty(endpoint),
        '目标',
        pretty(batch ? goals : suggestionGoals[0]),
      )
      if (form)
        console.log('只读预览会把目标、控件标签、类型和数值范围发送给本机模型，不读取菜单。')
      else {
        console.log(
          batch
            ? '只读预览可能读取可见菜单目录，每项目标至多查看一个菜单。'
            : '只读预览将打开应用，读取可见菜单目录，选择至多一个菜单查看项目。',
        )
        console.log('目标、菜单名称和控件标签会发送给上述本机模型。')
      }
      console.log('请勿使用敏感数据，确认建议后才会试验。')
    }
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
      ...imageGrant,
      ...(desktop || headless ? [] : ['--visible']),
      ...page.map((path) => '--page=' + path),
      ...asset.map((path) => '--asset=' + path),
      ...(menus ? ['--menus'] : []),
      ...menu.map((name) => '--menu=' + name),
      ...args,
    )
  let dir = join(out, native ? 'service' : 'view')
  const previewFlags = []
  if (autoFlag) previewFlags.push(autoFlag)
  if (discoverFields) previewFlags.push('--discover-fields')
  if (adjustment) previewFlags.push('--discover-' + adjustment)
  if (discoverOperations) previewFlags.push('--discover-operations')
  if (discoverTask) previewFlags.push('--discover-task', discoverTask)
  if (suggesting)
    previewFlags.push(
      ...suggestionGoals.flatMap((goal) => [suggestionFlag, goal]),
      '--endpoint',
      endpoint,
      '--model',
      model,
    )
  const preview = create(dir, native ? mode : previewFlags)
  const route = autoFlag || adjustment ? reviewedRoute(preview, linux) : undefined
  const fields = discoverFields || route?.mode === 'fields'
  const operations = discoverOperations || route?.mode === 'operations'
  let report = preview
  if (!native) {
    console.log('预览报告', join(dir, 'report.json'))
    let permission = desktop
      ? await chooseControls(preview, linux, join(dir, 'report.json'), route)
      : { scope: [] }
    if (permission?.probe) {
      dir = join(out, 'probe')
      report = create(dir, permission.probe)
      if (
        (route && !automaticReport(report, ['fieldProposal', 'fieldEvidence', 'suggestions'])) ||
        !matchesProbe(preview, report)
      ) {
        rmSync(dir, { recursive: true, force: true })
        throw Error('探测报告与获准字段或窗口不一致，已停止。')
      }
      const file = join(dir, 'report.json')
      console.log('字段探测报告', file)
      if (report.suggestions === null) {
        console.log('没有找到可复验的表单，已保留只读服务。')
        permission = { scope: [] }
      } else permission = await approveBatch(report, file)
    }
    if (!permission) return
    const { scope, taskApproval, effectLimit } = permission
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
      const approved = report
      report = create(dir, route?.menus.length ? ['--menu=' + route.menus[0], ...scope] : scope)
      const key = desktop ? 'approval' : 'resourceDigest'
      if (
        (route && !automaticReport(report)) ||
        !preview.identity[key] ||
        preview.identity[key] !== report.identity?.[key] ||
        (taskApproval && report.identity?.taskProposal?.approval !== taskApproval) ||
        (adjustments.includes(route?.mode) && !matchesAdjustment(preview, report, route.mode)) ||
        (route?.mode === 'document' && !(await matchesDocument(preview, report))) ||
        ((batch || fields) && !matchesBatch(approved, report)) ||
        (form && !matchesForm(preview.formProposal, report)) ||
        (effects && !matchesEffects(effectLimit, report)) ||
        (operations && !matchesOperations(preview, report))
      ) {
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
  if (task && report.identity.task) {
    const { search, plan, verification } = report.identity.task
    if (search) {
      const labels = new Map(report.identity.candidates.map((c) => [c.name, c.title]))
      const path = plan.steps.map((step) =>
        step.kind === 'keys'
          ? '数字键输入 ' + step.input
          : (step.kind === 'value' ? step.input + ' → ' : '') +
            pretty(labels.get(step.tool) ?? step.tool),
      )
      console.log('从', search.attempts.length, '种实测方案中选出', path.join(' · '))
      console.log(
        verification.relation ? '每次核算整数结果。' : '每次执行两遍，结果一致仍可能有误。',
      )
    }
    console.log('UTF-8 结果资源', pretty('live://session/export/txt'))
  }
  if (effects && report.edit)
    console.log('调用时用字符串参数 value 传入初值，结果为同一字段回读的新值。')
  if (fields && report.edit)
    for (const { form } of report.identity.batch)
      console.log(
        '表单工具',
        pretty(form.name),
        '字符串参数',
        pretty(form.plan.steps.map((s) => s.input)),
      )
  if (form && report.edit) {
    console.log('调用表单工具时请按下列参数名传入字符串')
    preview.formProposal.inputs.forEach(({ title }, i) =>
      console.log(pretty(report.identity.form.plan.steps[i].input), '→', pretty(title)),
    )
    console.log('结果来自', pretty(preview.formProposal.output.title))
  }
  if (adjustments.includes(route?.mode) && report.edit) {
    const { choiceProposal, stepperEvidence } = report.identity
    if (route.mode === 'settings')
      console.log('已验证', report.actions.length - 1, '项设置，每项试验后窗口均恢复到初始状态。')
    if (choiceProposal)
      console.log(
        '已验证',
        choiceProposal.options.length,
        '个选项。用字符串参数 value 传入选项原名。',
      )
    if (stepperEvidence) {
      const { step, min, max } = stepperEvidence
      console.log(
        `已验证步长 ${step}。工具允许的目标范围为 ${min} 至 ${max}，从初值向两侧各限 12 步。`,
      )
    }
  } else if (discovery && report.edit && route?.mode !== 'document')
    console.log(
      '已验证',
      report.actions.length - 1,
      '项操作。UTF-8 结果资源',
      pretty('live://session/export/txt'),
    )
  if (textFlag) {
    const { textOperation, textOperations = [] } = report.identity
    const operations = learnText && textOperation ? [textOperation] : textOperations
    for (const uri of new Set(operations.map((op) => op.resource)))
      console.log('UTF-8 结果资源', pretty(uri))
  }
  if (report.store) {
    console.log('只读配置', join(dir, 'read-only.mcp.json'))
    console.log('核对并保留服务摘要', report.pin)
  }
  console.log('可以把上方配置中的服务条目加入自己的 MCP 客户端。保留应用与服务的原始路径。')
  if ((discovery && !report.edit) || (!demo && !suggesting)) return
  if (!suggesting && (!process.env.ANY2MCP_MODEL_FILE || !process.env.ANY2MCP_MODEL_SHA256)) {
    console.log('未指定本机模型，已完成服务生成。可直接在自己的 Agent 中使用 mcp.json。')
    return
  }
  if (suggesting) {
    console.log('如输入新任务，将继续使用本机模型', pretty(model), pretty(endpoint))
    console.log(
      '新任务、可用工具说明、界面数据和操作结果将发送给该模型。会话记录与回读文件会保存在本机。',
    )
  } else console.log('本机模型将收到目标和界面数据，并保存任务记录。')
  const goal = await prompt('输入任务让本机 AI 使用这份 MCP。直接回车只生成服务。')
  if (!goal) return
  terminal.close()
  const result = join(out, 'result')
  const grants = [
    '--pin',
    report.pin,
    '--confirm-open',
    ...imageGrant,
    ...(report.edit ? ['--confirm-edit'] : []),
    ...(report.store ? ['--confirm-store'] : []),
    ...(page.length ? ['--max-steps', '24'] : []),
    '--goal',
    goal,
    '--out',
    result,
  ]
  if (suggesting) {
    const { ask } = await import('./ask.mjs')
    await ask(cli, [dir, '--endpoint', endpoint, '--model', model, ...grants])
    const session = JSON.parse(await readFile(join(result, 'session.json'), 'utf8'))
    if (session.answer) console.log('模型回答', pretty(session.answer))
    if (session.final?.text) console.log('实际回读', pretty(session.final.text))
    console.log('会话与回读文件', result)
    return
  }
  execFileSync(
    process.execPath,
    [local('./local.mjs'), '--agent', dir, ...(installed ? ['--installed'] : []), ...grants],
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
