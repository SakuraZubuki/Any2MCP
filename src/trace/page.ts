type Row = Record<string, string>
type Field = { name: string; min: number; max: number; choices?: string[] }
type Tool = { name: string; provider: string; inputs: Field[]; outputs: Field[] }
type Workflow = {
  inputs: Record<string, unknown>
  steps: { id: string; tool: string; args: Record<string, string | { constant: string }> }[]
  outputs: Row
}
type Published = {
  name: string
  pin: string
  mode: string
  verification: { passed: number }
  config: string
  exampleFile?: string
}
type Methods = {
  catalog: [{ query?: string }, { tools: Tool[] }]
  begin: [{ input: Row }, { example: number }]
  step: [{ tool: string; input: Row }, { step: number; output: Row }]
  finish: [{ output: Row }, { recorded: number }]
  discard: [{ all?: boolean }, { recorded: number }]
  preview: [Record<string, never>, { workflow: Workflow }]
  publish: [{ name: string; holdout: { input: Row; output: Row } }, Published]
  run: [{ name: string; pin: string; input: Row }, { output: Row }]
}
type Pair = { key: string; value: string }
type Action = { tool: string; bindings: Row }
type Pattern = { keys: string[]; steps: Action[]; outputs: Pair[] }
type Draft = { input: Row; steps: (Action & { output: Row })[]; outputs: Pair[]; edited: boolean }
type Source = { key: string; value: string; ref: string; group: string }

// This function is serialized after TypeScript compilation. Keep its helpers local.
// No lesson data, tool metadata or error messages are interpolated into markup.
function teachingApp() {
  function get<T extends HTMLElement = HTMLElement>(id: string) {
    return document.getElementById(id) as T
  }
  function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', label = '') {
    const node = document.createElement(tag)
    node.className = cls
    node.textContent = label
    return node
  }
  function box(cls: string, ...nodes: HTMLElement[]) {
    const node = el('div', cls)
    node.append(...nodes)
    return node
  }
  const note = (text: string) => el('p', 'note', text)
  function button(id: string, text: string, fn: () => void, cls = 'secondary') {
    const b = el('button', cls, text)
    b.type = 'button'
    if (id) b.id = id
    b.onclick = () => {
      if (!busy) fn()
    }
    return b
  }
  function panel(title: string, hint = '') {
    const card = el('section', 'card')
    card.append(el('h2', '', title))
    if (hint) card.append(note(hint))
    return card
  }
  function control(id: string, label: string, value = '', placeholder = '', multi = false) {
    const node = multi ? el('textarea') : el('input')
    node.id = id
    node.autocomplete = 'off'
    node.spellcheck = false
    node.setAttribute('aria-label', label)
    node.maxLength = multi ? 4096 : 63
    node.placeholder = placeholder
    node.value = value
    if (node instanceof HTMLTextAreaElement) {
      node.rows = 1
      node.addEventListener('input', () => {
        node.style.height = 'auto'
        node.style.height = Math.min(node.scrollHeight + 2, 136) + 'px'
      })
    }
    return node
  }
  const text = (id: string) => get<HTMLInputElement>(id).value
  const label = (title: string, node: HTMLElement) => {
    const wrapper = el('label', 'field')
    wrapper.append(el('span', '', title), node)
    return wrapper
  }
  const messages: Row = {
    KEY: '请用字母开头的英文标识符，最多 63 个字符，可含数字和下划线。请勿使用敏感字段名。',
    DUPLICATE: '同一组中不能有重复的字段名。',
    PICK: '请选择每一个参数或输出字段的来源。',
    CHOICE: '这个值不符合当前参数的长度或枚举限制。请换一个字段。',
    TRACE_VARY_TRAINING: '部分字段始终相同。请再示范一次，让每个输入和最终输出都有变化。',
    TRACE_UNUSED_STEP: '有步骤的结果没有被使用。请清空后重录，确保每一步都参与后续操作或最终输出。',
    TRACE_UNUSED_INPUT: '有输入未被使用。请清空后重录，保留实际需要的字段。',
    TRACE_UNMATCHED: '各轮的字段连接不一致。请核对参数与结果来源，清空后按相同连接重录。',
    TRACE_UNAVAILABLE: '教学服务暂时不可用。请检查授权和工具状态，再重试。',
    TRACE_AMBIGUOUS: '有多个字段能解释现有结果。请再录一轮，让相同的值产生差异。',
    TRACE_FIELDS: '本轮字段与第一轮不同，请检查字段名。',
    TRACE_ARGUMENTS: '参数不符合工具要求，请检查字段来源和长度。',
    TRACE_EXAMPLES_SAVE: '无法保存复验文件，请检查工作区或更换同名任务。未发布。',
    TRACE_EXAMPLES_SIZE: '复验文件超出 2 MiB 限制。请缩短示例。',
    TRACE_INPUT: '输入格式不符合要求，请检查名称、长度和字段值。',
    TRACE_DUPLICATE_INPUT: '已用过这组输入。请换一组不同的值。',
    TRACE_SEQUENCE: '每一轮都要按相同顺序完成所有步骤。',
    TRACE_LIMIT: '已达到录制上限，请预览或重新开始。',
    TRACE_REPLAY: '重新执行时结果不一致。请核对来源和工具版本，重新录制。',
    TRACE_UNOBSERVED_ARGUMENT: '参数只能使用本轮已有字段或工具声明的固定选项。',
    TRACE_UNOBSERVED_RESULT: '结果只能选自本轮已执行步骤的输出。',
    TRACE_REVISION_CHANGED: '工具版本发生变化，请重新审核授权后再开启工作台。',
    TRACE_CALL_FAILED: '工具调用失败。请核对参数和值，再重试本步骤。',
    TRACE_RESULT: '工具返回的字段不符合约定，请核对工具版本。',
    TRACE_CONNECTION: '与教学服务的连接已中断，请重新启动工作台。',
    TRACE_PUBLISH_LIMIT: '已达到发布尝试次数上限，请重新启动工作台。',
    GENERATE_FIELDS: '请让验证示例的字段与录制示例保持一致。',
    GENERATE_VARY_TRAINING: '训练示例的每个输入和输出字段都需要出现不同的值。',
    GENERATE_DUPLICATE_INPUT: '验证输入和训练示例重复。请使用全新的输入。',
    GENERATE_DUPLICATE_NAME: '工具名已被占用，请换一个名称。',
    GENERATE_DESTINATION_EXISTS: '同名工具目录已存在。请换一个名称，原目录将保留。',
    GENERATE_HOLDOUT_FAILED: '独立验证未通过。请检查新示例的预期结果，或补充训练示例。',
    GENERATE_REPLAY_FAILED: '示例复测未通过，未发布工具。请检查步骤和字段连接。',
  }
  const main = get('main'),
    side = get('side'),
    workspace = get<HTMLFieldSetElement>('workspace')
  let tools: Tool[] = [],
    busy = false,
    ready = false,
    recorded = 0
  let entries: Pair[] = [{ key: '', value: '' }],
    pattern: Pattern | undefined,
    draft: Draft | undefined
  let picked = '',
    active = '',
    search = '',
    bindings: Row = {},
    preview: Workflow | undefined,
    published: Published | undefined
  function status(message = '', kind = '') {
    const bar = get('status')
    bar.className = kind
    bar.textContent = message
    bar.hidden = !message
  }
  function warn(code: string) {
    const known = Object.hasOwn(messages, code)
    const message = known ? messages[code]! : '操作未完成。请核对示例、工具和授权后再试。'
    status(message + (known && code.includes('_') ? '  ·  ' + code : ''), 'error')
    get('status').scrollIntoView({ block: 'nearest' })
  }
  function teach<K extends keyof Methods>(method: K, args: Methods[K][0]): Promise<Methods[K][1]> {
    const bridge = (
      window as unknown as { teach: (name: string, data: unknown) => Promise<Methods[K][1]> }
    ).teach
    return bridge('a2m_' + method, args)
  }
  async function task(message: string, action: () => Promise<void>) {
    if (busy) return
    busy = true
    workspace.disabled = true
    workspace.setAttribute('aria-busy', 'true')
    status(message, 'pending')
    try {
      await action()
    } catch (e) {
      const code = e instanceof Error ? e.message.replace(/^Error: /, '') : ''
      warn(code)
    } finally {
      busy = false
      workspace.disabled = false
      workspace.removeAttribute('aria-busy')
    }
  }
  function valid(key: string) {
    if (
      !/^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(key) ||
      key in Object.prototype ||
      key === 'prototype' ||
      /pass(word|wd|phrase|code)|secret|token|credential|cookie|auth(orization)?$|api[_-]?key|private[_-]?key|session|csrf|otp/i.test(
        key,
      )
    )
      throw new Error('KEY')
    return key
  }
  function pairs(rows: Pair[], transform = (v: string) => v) {
    const data = Object.fromEntries(rows.map((row) => [valid(row.key), transform(row.value)]))
    if (Object.keys(data).length !== rows.length) throw new Error('DUPLICATE')
    return data
  }
  function sources() {
    const list: Source[] = []
    const append = (values: Row, prefix: string, group: string) => {
      for (const [key, value] of Object.entries(values))
        list.push({ key, value, ref: prefix + '.' + key, group })
    }
    if (draft) {
      append(draft.input, 'input', '输入')
      draft.steps.forEach((s, i) => append(s.output, 'step' + (i + 1), '步骤 ' + (i + 1)))
    }
    return list
  }
  const allowed = (f: Field, v: string) =>
    v.length >= f.min && v.length <= f.max && (!f.choices || f.choices.includes(v))
  const constants = (f: Field) =>
    (f.choices ?? [])
      .filter((v) => /^[a-zA-Z0-9_-]{1,64}$/.test(v))
      .map((value) => ({ key: value, ref: 'fixed.' + value, group: '固定选项', value }))
  function options(f?: Field) {
    return f
      ? [...sources().filter((s) => allowed(f, s.value)), ...constants(f)]
      : sources().filter((s) => !s.ref.startsWith('input.'))
  }
  function resolve(ref: string, f?: Field) {
    const source = options(f).find((s) => s.ref === ref)
    if (!source) throw new Error('PICK')
    return source.value
  }
  function guess(f: Field) {
    const choices = options(f)
    const latest = choices.filter((s) => s.ref.startsWith('step' + draft!.steps.length + '.'))
    const fields = choices.filter((s) => !s.ref.startsWith('fixed.'))
    const match = fields.filter((s) => s.key === f.name)
    for (const pool of [match, latest, fields, choices]) if (pool.length === 1) return pool[0]!.ref
    return ''
  }
  function choose(name: string) {
    picked = name
    const tool = tools.find((t) => t.name === picked)
    const old = pattern?.steps[draft?.steps.length ?? 0]
    bindings = {}
    if (tool && draft)
      for (const f of tool.inputs) {
        const ref = old?.bindings[f.name]
        bindings[f.name] = ref ? (options(f).some((v) => v.ref === ref) ? ref : '') : guess(f)
      }
    active = tool?.inputs.length ? 'arg-' + tool.inputs[0]!.name : 'output-value-0'
  }
  const shorten = (s: string) => (s.length > 72 ? s.slice(0, 71) + '…' : s || '（空字符串）')
  function target(id: string) {
    active = id
    document.querySelectorAll('.target').forEach((n) => n.classList.remove('target'))
    const field = get<HTMLSelectElement>(id)
    if (field) field.classList.add('target')
    const hint = get('destination')
    if (hint)
      hint.textContent = field
        ? '点选下方字段，填入「' + field.getAttribute('aria-label') + '」。'
        : '先选择一个参数或输出位置。'
  }
  function selector(
    id: string,
    title: string,
    ref: string,
    set: (value: string) => void,
    f?: Field,
  ) {
    const node = el('select')
    node.id = id
    node.setAttribute('aria-label', title)
    node.add(new Option('选择字段来源', ''))
    for (const s of options(f)) {
      const description = s.ref.startsWith('fixed.')
        ? '固定选项 · ' + s.value
        : s.group + ' · ' + s.key + '  /  ' + shorten(s.value)
      node.add(new Option(description, s.ref))
    }
    node.value = ref
    node.onfocus = () => target(id)
    node.onchange = () => {
      target(id)
      set(node.value)
    }
    return node
  }
  function put(ref: string) {
    const node = get<HTMLSelectElement>(active)
    if (!node || !Array.from(node.options).some((o) => o.value === ref)) return warn('CHOICE')
    node.value = ref
    node.dispatchEvent(new Event('change'))
    status('已填入「' + node.getAttribute('aria-label') + '」。', 'ok')
  }
  function drawSources() {
    const card = panel('可用字段')
    card.append(Object.assign(note(''), { id: 'destination' }))
    const item = (title: string, prefix: string) => {
      const group = el('section', 'group')
      group.append(el('h3', '', title))
      for (const s of sources().filter((s) => s.ref.startsWith(prefix + '.'))) {
        const b = button('', '', () => put(s.ref), 'source')
        b.dataset.ref = s.ref
        b.append(
          el('span', 'mono', s.key),
          el('span', 'value', s.value || '（空字符串）'),
          el('span', 'linkmark', '↙'),
        )
        group.append(b)
      }
      card.append(group)
    }
    item('本轮输入', 'input')
    draft!.steps.forEach((s, i) => item('步骤 ' + (i + 1) + '  /  ' + s.tool, 'step' + (i + 1)))
    side.append(card)
    target(active)
  }
  function catalog() {
    const card = panel('已授权工具')
    const count = el('span', 'count')
    card.querySelector('h2')!.append(count)
    const filter = control('search', '搜索工具', search, '按名称、来源或字段搜索')
    const list = el('div', 'tool-list')
    filter.maxLength = 120
    const draw = () => {
      const term = search.toLowerCase().trim()
      const matches = tools.filter((t) =>
        [t.provider, t.name, ...t.inputs.map((f) => f.name), ...t.outputs.map((f) => f.name)]
          .join(' ')
          .toLowerCase()
          .includes(term),
      )
      list.replaceChildren()
      count.textContent = term ? matches.length + ' / ' + tools.length : String(tools.length)
      if (!matches.length) list.append(note('没有匹配的工具。'))
      for (const t of matches) {
        const b = button(
          '',
          '',
          () => {
            choose(t.name)
            if (draft) {
              render()
              get('tool').focus()
            } else {
              draw()
              status('已选择首个工具。开始本轮后，可核对参数再执行。', 'ok')
            }
          },
          'tool-item',
        )
        b.dataset.tool = t.name
        b.disabled = !t.outputs.length
        b.setAttribute('aria-pressed', String(picked === t.name))
        b.append(
          box('line', el('strong', 'mono', t.name), el('span', 'provider', t.provider)),
          el(
            'span',
            'schema',
            t.inputs.map((f) => f.name).join(' · ') +
              '  →  ' +
              (t.outputs.map((f) => f.name).join(' · ') || '缺少输出声明'),
          ),
        )
        list.append(b)
      }
    }
    filter.oninput = () => {
      search = filter.value
      draw()
    }
    draw()
    card.append(filter, list)
    side.append(card)
  }
  function editPairs(kind: 'input' | 'output', rows: Pair[]) {
    const output = kind === 'output',
      locked = !!pattern
    const area = el('div', 'pairs')
    const edit = () => {
      if (output) draft!.edited = true
    }
    const draw = () => {
      area.replaceChildren()
      rows.forEach((row, i) => {
        const number = String(i + 1)
        const key = control(
          kind + '-key-' + i,
          '字段名 ' + number,
          row.key,
          output ? '例如 result' : '例如 item',
        )
        key.readOnly = locked
        key.oninput = () => {
          row.key = key.value
          edit()
        }
        const id = kind + '-value-' + i
        let value: HTMLElement
        if (output) {
          value = selector(id, '输出 ' + number, row.value, (ref) => {
            if (!locked && !row.key && ref) key.value = row.key = ref.split('.')[1]!
            row.value = ref
            edit()
          })
        } else {
          const input = control(id, '示例值 ' + number, row.value, '填写本轮输入', true)
          input.oninput = () => {
            row.value = input.value
          }
          value = input
        }
        const line = box('pair', label('字段名', key), label(output ? '结果来源' : '示例值', value))
        if (!locked && rows.length > 1) {
          const del = button(
            '',
            '×',
            () => {
              rows.splice(i, 1)
              edit()
              draw()
              if (output) target('output-value-0')
            },
            'remove',
          )
          del.setAttribute('aria-label', '移除第 ' + number + ' 个字段')
          line.append(del)
        }
        area.append(line)
      })
      if (!locked && rows.length < 8) {
        area.append(
          button(
            'add-' + kind,
            output ? '＋ 添加输出' : '＋ 添加输入',
            () => {
              rows.push({ key: '', value: '' })
              edit()
              draw()
              const i = rows.length - 1
              if (output) target('output-value-' + i)
              get(kind + '-key-' + i).focus()
            },
            'link',
          ),
        )
      }
    }
    draw()
    return area
  }
  function begin() {
    void task('正在开始新一轮示例…', async () => {
      const input = pairs(entries)
      const result = await teach('begin', { input })
      draft = { input, steps: [], outputs: [], edited: false }
      const available = tools.filter((t) => t.outputs.length)
      choose(
        pattern?.steps[0]?.tool || picked || (available.length === 1 ? available[0]!.name : ''),
      )
      render()
      status('第 ' + result.example + ' 轮已开始。执行前请核对参数来源。', 'ok')
    })
  }
  function step(tool: Tool) {
    void task('正在调用已授权的只读工具…', async () => {
      const current = draft!
      const input = Object.fromEntries(
        tool.inputs.map((f) => [f.name, resolve(bindings[f.name]!, f)]),
      )
      const result = await teach('step', { tool: tool.name, input })
      current.steps.push({ tool: tool.name, bindings: { ...bindings }, output: result.output })
      const next = pattern?.steps[current.steps.length]
      if (pattern && !next) current.outputs = pattern.outputs.map((p) => ({ ...p }))
      else if (!pattern && !current.edited) {
        const key = Object.keys(result.output)[0]!
        current.outputs = [{ key, value: 'step' + result.step + '.' + key }]
      }
      choose(next?.tool ?? '')
      render()
      status(
        '步骤 ' +
          result.step +
          ' 已完成。' +
          (next ? '下一步已沿用上一轮的连接，请核对参数。' : '请核对结果和要返回的字段。'),
        'ok',
      )
    })
  }
  function finish() {
    void task('正在记录本轮示例…', async () => {
      const current = draft!
      const output = pairs(current.outputs, (ref) => resolve(ref))
      const response = await teach('finish', { output })
      pattern = {
        keys: Object.keys(current.input),
        steps: current.steps.map(({ tool, bindings }) => ({ tool, bindings })),
        outputs: current.outputs.map((row) => ({ ...row })),
      }
      recorded = response.recorded
      resetDraft()
      render()
      status(
        recorded < 2
          ? '已记录首轮。请让下一轮的每个输入和最终输出都发生变化。'
          : '已记录 ' + recorded + ' 轮。可以预览流程，或补充更多示例。',
        'ok',
      )
    })
  }
  function resetDraft() {
    entries = (pattern?.keys ?? ['']).map((key) => ({ key, value: '' }))
    draft = undefined
    preview = undefined
    published = undefined
    picked = ''
    active = ''
    bindings = {}
    search = ''
  }
  function discard(all = false) {
    void task('正在丢弃示例…', async () => {
      const response = await teach('discard', all ? { all: true } : {})
      recorded = response.recorded
      if (all) pattern = undefined
      resetDraft()
      render()
      status(all ? '已清空本次教学记录。已发布的工具不受影响。' : '已丢弃当前这一轮。', 'ok')
    })
  }
  function review() {
    void task('正在比较各轮示例并推断字段连接…', async () => {
      preview = (await teach('preview', {})).workflow
      render()
      status('流程已推断。请核对每一步的字段来源，确认无误后再发布。', 'ok')
    })
  }
  function readFields(prefix: string, keys: string[]) {
    return Object.fromEntries(keys.map((k) => [k, text(prefix + k)]))
  }
  function publish() {
    void task('正在重新执行已录制步骤，并核验独立示例。请保持窗口开启…', async () => {
      const name = valid(text('name'))
      if (['mcp', 'report', 'input'].includes(name.toLowerCase()) || /^a2m_/i.test(name))
        throw new Error('KEY')
      const input = readFields('holdout-in-', Object.keys(preview!.inputs))
      const output = readFields('holdout-out-', Object.keys(preview!.outputs))
      published = await teach('publish', { name, holdout: { input, output } })
      recorded = 0
      pattern = undefined
      render()
      status('验证通过。新工具已写入获批的本地工作区。', 'ok')
    })
  }
  function run() {
    const result = get('run-result')
    result.replaceChildren()
    result.hidden = true
    void task('正在使用已发布版本执行任务…', async () => {
      const { name, pin } = published!
      const input = readFields('run-in-', Object.keys(preview!.inputs))
      const { output } = await teach('run', { name, pin, input })
      result.append(el('h3', '', '执行结果'))
      for (const [key, value] of Object.entries(output)) {
        result.append(
          box('return', el('strong', 'mono', key), el('span', 'value', value || '（空字符串）')),
        )
      }
      result.hidden = false
      status('试运行完成。', 'ok')
    })
  }
  function intro() {
    if (pattern) {
      const sequence = panel('已录制的流程', '下一轮会复用相同工具和字段连接，你仍可逐步核对参数。')
      const chips = el('div', 'trail')
      for (const s of pattern.steps) {
        if (chips.childElementCount) chips.append(el('span', 'arrow', '→'))
        chips.append(el('span', 'tag mono', s.tool))
      }
      sequence.append(chips)
      if (recorded >= 2)
        sequence.append(box('actions', button('preview', '预览流程  →', review, 'primary')))
      main.append(sequence)
    }
    if (recorded < 11) {
      const card = panel(
        '第 ' + (recorded + 1) + ' 轮输入',
        pattern
          ? '字段名沿用上一轮。请填写一组不同的新值。'
          : '每个字段代表任务需要的一个值。字段名以英文字母开头，可含数字和下划线。',
      )
      card.append(editPairs('input', entries))
      const start = button('begin', '开始本轮  →', begin, recorded >= 2 ? 'secondary' : 'primary')
      start.disabled = !tools.some((t) => t.outputs.length)
      card.append(box('actions', note('每轮最多 8 个输入字段'), start))
      main.append(card)
    }
    if (!pattern) {
      const guide = panel('怎样示范一次任务？')
      const lane = box(
        'guide',
        box(
          'guide-step',
          el('span', 'badge', '1'),
          el('strong', '', '给出输入'),
          note('填写一组非敏感示例。'),
        ),
        box(
          'guide-step',
          el('span', 'badge', '2'),
          el('strong', '', '逐步执行'),
          note('点选字段，连接工具。'),
        ),
        box(
          'guide-step',
          el('span', 'badge', '3'),
          el('strong', '', '选取输出'),
          note('为需要的结果命名。'),
        ),
      )
      guide.append(lane, note('换一组输入再示范一次。预览后，还需一组答案已知的新示例做独立验证。'))
      main.append(guide)
    }
    catalog()
  }
  function record(current: Draft) {
    const count = current.steps.length
    const next = pattern?.steps[count]
    const head = box(
      'line',
      el('strong', '', '第 ' + (recorded + 1) + ' 轮 · 已执行 ' + count + ' 步'),
      button('discard', '丢弃本轮', () => discard(), 'link muted'),
    )
    main.append(head)
    if (count < 8 && (!pattern || next)) {
      const card = panel(
        '步骤 ' + (count + 1),
        next
          ? '工具顺序已锁定。可更改下方的参数来源，再执行这一步。'
          : count
            ? '可以继续连接工具，也可以直接选取下方的最终输出。'
            : '从已授权工具中选择第一步，执行时将真实调用该工具。',
      )
      const select = el('select')
      select.id = 'tool'
      select.add(new Option(count ? '选择下一项工具（可选）' : '选择要调用的工具', ''))
      for (const t of tools)
        if (t.outputs.length) select.add(new Option(t.name + '  ·  ' + t.provider, t.name))
      select.value = picked
      select.disabled = !!next
      select.onchange = () => {
        choose(select.value)
        render()
        get('tool').focus()
      }
      card.append(label('使用工具', select))
      const tool = tools.find((t) => t.name === picked)
      if (tool) {
        for (const f of tool.inputs) {
          const input = selector(
            'arg-' + f.name,
            '参数 ' + f.name,
            bindings[f.name]!,
            (v) => {
              bindings[f.name] = v
            },
            f,
          )
          card.append(label('参数 · ' + f.name, input))
          if (input.options.length === 1)
            card.append(note('没有符合要求的来源。请检查已提供的字段和长度限制。'))
        }
        const actions = box('actions')
        if (count && !next)
          actions.append(
            button(
              'cancel-step',
              '取消追加',
              () => {
                choose('')
                render()
              },
              'link muted',
            ),
          )
        actions.append(button('step', '执行这一步  →', () => step(tool), 'primary'))
        card.append(actions)
      }
      main.append(card)
    }
    if (count && !next) {
      const card = panel('本轮最终输出', '选择执行结果作为任务的返回值，可用字段名为它重新命名。')
      card.append(editPairs('output', current.outputs))
      const done = button('finish', '完成本轮  ✓', finish, 'primary')
      done.disabled = !!picked
      card.append(
        box(
          'actions',
          note(picked ? '请先执行或取消追加的步骤。' : '只能使用已观察到的结果。'),
          done,
        ),
      )
      main.append(card)
    }
    drawSources()
    if (!pattern && count < 8) catalog()
  }
  function rowFields(prefix: string, keys: string[], hint: string) {
    const group = el('div', 'row-fields')
    for (const k of keys) group.append(label(k, control(prefix + k, k, '', hint, true)))
    return group
  }
  function flow(doc: Workflow) {
    const summary = panel('推断出的流程', recorded + ' 轮示例  ·  ' + doc.steps.length + ' 个步骤')
    summary.id = 'preview-flow'
    function node(title: string, items: [string, string][], number: string) {
      const lines = el('div', 'wires')
      lines.append(el('strong', 'mono', title))
      for (const [key, ref] of items) {
        lines.append(
          box('wire', el('span', 'mono', ref), el('span', 'arrow', '→'), el('span', 'mono', key)),
        )
      }
      summary.append(box('node', el('span', 'badge', number), lines))
    }
    doc.steps.forEach((s, i) =>
      node(
        s.id + ' · ' + s.tool,
        Object.entries(s.args).map(([key, source]) => [
          key,
          typeof source === 'string' ? source : '固定选项 · ' + source.constant,
        ]),
        String(i + 1),
      ),
    )
    node('最终输出', Object.entries(doc.outputs), '✓')
    summary.append(
      button(
        'back',
        '← 返回录制',
        () => {
          preview = undefined
          render()
          status()
        },
        'link',
      ),
    )
    main.append(summary)
    const check = panel('独立验证', '请使用未录制过的输入，独立填写你已知的正确答案。')
    check.append(label('新工具名', control('name', '新工具名', '', '例如 lookup_item')))
    check.append(
      el('h3', 'sub', '新输入'),
      rowFields('holdout-in-', Object.keys(doc.inputs), '新输入值'),
    )
    check.append(
      el('h3', 'sub', '正确答案'),
      rowFields('holdout-out-', Object.keys(doc.outputs), '预期输出值'),
    )
    check.append(
      note('发布时会复测全部示例，并在工作区创建新目录。同名目录不会被覆盖。'),
      ...(document.body.dataset.keep === 'true'
        ? [note('已启用复验文件。任务输入和预期答案将另存为本机明文文件。')]
        : []),
      button('publish', '验证并发布  →', publish, 'primary wide'),
    )
    side.append(check)
  }
  function done(result: Published) {
    const card = panel('试运行已发布工具', '输入一组新值，调用刚刚验证过的版本。')
    card.append(
      rowFields('run-in-', Object.keys(preview!.inputs), '输入测试值'),
      box('actions', button('run', '运行工具  →', run, 'primary')),
    )
    const output = el('div', 'returns')
    output.hidden = true
    output.id = 'run-result'
    card.append(output)
    main.append(card)
    const info = panel(result.name, '已通过 ' + result.verification.passed + ' 组验证')
    info.append(
      el('h3', 'sub', '本地 MCP 配置'),
      el('code', 'path', result.config),
      note('相对于本次授权的工作区。'),
    )
    info.append(
      button(
        'new',
        '开始新教学',
        () => {
          resetDraft()
          render()
          status()
        },
        'secondary wide',
      ),
    )
    if (result.exampleFile)
      info.append(
        el('h3', 'sub', '本机复验文件'),
        el('code', 'path', result.exampleFile),
        note('内含示例输入和正确答案，请单独保管。'),
      )
    side.append(info)
  }
  function render() {
    main.replaceChildren()
    side.replaceChildren()
    get('clear').hidden = !!published
    const stage = published ? 3 : preview ? 2 : draft ? 1 : 0
    document.querySelectorAll('#progress li').forEach((node, i) => {
      node.className = i === stage ? 'current' : i < stage ? 'past' : ''
      if (i === stage) node.setAttribute('aria-current', 'step')
      else node.removeAttribute('aria-current')
    })
    get('title').textContent = published
      ? '工具已发布'
      : preview
        ? '核对流程并验证'
        : draft
          ? '按顺序演示操作'
          : recorded >= 2
            ? '示例已就绪'
            : recorded
              ? '再示范一次'
              : '从一组示例开始'
    get('subtitle').textContent = published
      ? '仅在本地工作区保存工具配置。'
      : preview
        ? '复核字段连接，再用独立示例检验工具。'
        : draft
          ? '每一步的结果都可用于后续步骤。'
          : '先教会系统怎么做，再让它用新的输入完成同一任务。'
    get('meter').hidden = !!published
    get('rounds').textContent = recorded + ' 轮'
    get('goal').textContent = recorded >= 2 ? '可预览' : '至少 2 轮'
    get('dots').className = recorded >= 2 ? 'full' : recorded === 1 ? 'half' : ''
    if (!ready) {
      main.append(panel('正在读取工具目录'))
      return
    }
    if (published) done(published)
    else if (preview) flow(preview)
    else if (draft) record(draft)
    else intro()
  }
  const dialog = get<HTMLDialogElement>('confirm')
  get('clear').onclick = () => {
    if (!busy) dialog.showModal()
  }
  get('confirm-clear').onclick = () => {
    dialog.close()
    discard(true)
  }
  get('cancel-clear').onclick = () => dialog.close()
  get('retry').onclick = () => load()
  function load() {
    get('retry').hidden = true
    render()
    void task('正在读取已授权的工具…', async () => {
      try {
        tools = (await teach('catalog', {})).tools
        ready = true
        render()
        if (!tools.some((t) => t.outputs.length))
          status('没有可用的只读工具。请检查启动时的授权范围。', 'error')
        else status()
      } finally {
        if (!ready) {
          main.replaceChildren(
            panel('工具目录暂时不可用', '请检查本地服务和已授权的目录，然后重试。'),
          )
          get('retry').hidden = false
        }
      }
    })
  }
  load()
}

export function teachingPage(keepExamples = false): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'">
<title>Any2MCP · 教学工作台</title>
<style>
:root{color-scheme:light;--ink:#172d3b;--muted:#627383;--line:#dae3e6;--brand:#006956;--mint:#e5f5ef;--sheet:#fff;--code:ui-monospace,"SFMono-Regular",Menlo,Consolas,monospace}
*{box-sizing:border-box;min-width:0}
[hidden]{display:none!important}
body{margin:0;background:#f4f7f8;color:var(--ink);font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;overflow-wrap:anywhere}
h1,h2,h3,p{margin:0}
h1{font-size:clamp(25px,2.5vw,34px);letter-spacing:-.04em;line-height:1.25}
h2{font-size:18px;margin-bottom:5px;letter-spacing:-.02em;display:flex;gap:10px;align-items:center}
h3{font-size:13px;font-weight:600}
button,input,textarea,select{font:inherit;color:inherit}
button{cursor:pointer;border:none;display:inline-flex;justify-content:center;align-items:center;background:none;padding:0;font-weight:600;line-height:1.45;transition:background .15s,color .15s,border-color .15s}
button:disabled{cursor:not-allowed;opacity:.5}
:focus-visible{outline:3px solid #009e8570;outline-offset:3px}
input,textarea,select{display:block;background:white;width:100%;min-height:44px;padding:10px 12px;line-height:22px;border:1px solid #c9d5da;border-radius:9px;resize:vertical}
select{cursor:pointer;text-overflow:ellipsis;padding-right:22px;white-space:nowrap}
.target,input:focus,textarea:focus,select:focus{border-color:#008571;box-shadow:0 0 0 3px #00857118;outline:0}
input[readonly],select:disabled{background:#f3f6f7;color:#425668;opacity:1}
::placeholder{color:#82919b}
.primary,.secondary,.danger{min-height:43px;border-radius:9px;padding:11px 19px}
.primary{background:var(--brand);color:white;box-shadow:0 2px 4px #0055441a}
.primary:hover:not(:disabled){background:#005346}
.secondary{border:1px solid #c9d5da;background:white}
.secondary:hover,.source:hover,.tool-item:hover{background:#f2faf7}
.danger{background:#aa3934;color:white}
.link{color:var(--brand);font-size:13px;padding:8px 1px}
.link:hover{text-decoration:underline}
.wide{width:100%;margin-top:20px}
.note,.muted{color:var(--muted);font-size:13px;font-weight:400}
.mono,.value,code{font-family:var(--code);font-size:13px}
fieldset{border:0;margin:0;padding:0}
.wrap{width:min(1140px,calc(100% - 80px));margin:auto}
header{border-bottom:1px solid var(--line);background:white}
.bar,.line,.actions,.heading,.mark,.privacy,#meter,.brand{display:flex;align-items:center;gap:12px}
.bar,.line,.heading{justify-content:space-between}
.bar{height:72px}
.brand{font-size:16px;font-weight:600}
.brand b{font-size:19px;letter-spacing:-.05em}
.logo{height:34px;width:34px}
.sep{height:18px;width:1px;background:var(--line);margin:0 3px}
.privacy{font-size:12px;font-weight:500;color:var(--brand);gap:7px;background:var(--mint);border-radius:30px;padding:5px 11px}
.privacy:before{content:'';width:7px;height:7px;border-radius:50%;background:#0c9278}
#progress{display:flex;list-style:none;padding:0;margin:0;gap:13px}
#progress li{display:flex;gap:7px;align-items:center;color:var(--muted);font-size:13px;font-weight:500}
#progress li+li:before{content:'';height:1px;background:var(--line);width:20px;margin-right:4px}
#progress i,.badge{display:inline-grid;place-items:center;font:600 12px var(--code);width:23px;height:23px;border-radius:50%;background:#eff3f4;flex:none}
#progress .current{color:var(--brand);font-weight:700}
#progress .current i{background:var(--brand);color:white}
#progress .past i,.badge{background:var(--mint);color:var(--brand)}
.heading{padding:36px 0 26px}
#subtitle{margin-top:8px;color:var(--muted)}
#meter{gap:16px;padding-left:12px}
#rounds{font-size:18px;white-space:nowrap}
#goal{font-size:12px;color:var(--muted);white-space:nowrap}
#dots{display:flex;gap:5px;margin-bottom:4px}
#dots:before,#dots:after{content:'';display:block;width:32px;height:5px;background:#d8e2e5;border-radius:5px}
#dots.half:before,#dots.full:before,#dots.full:after{background:#06896e}
#status{font-size:13px;font-weight:500;padding:12px 17px;border-radius:10px;margin:0 0 18px;background:var(--mint);color:#095c50}
#status.error{background:#fff0e7;color:#923e1d}
#status.pending{background:#e3efff;color:#184d81}
#status.pending:before{content:'';display:inline-block;width:11px;height:11px;border-radius:50%;border:2px solid;border-left-color:transparent;vertical-align:-2px;margin-right:10px;animation:spin .9s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
.grid{display:grid;grid-template-columns:minmax(0,1.63fr) minmax(315px,1fr);gap:24px;align-items:start}
#main,#side{display:grid;gap:18px}
.card,dialog{background:var(--sheet);border:1px solid var(--line);border-radius:16px;padding:25px 27px;box-shadow:0 3px 8px #1f414a04}
.card>.note{margin-top:4px}
.actions{justify-content:flex-end;flex-wrap:wrap;border-top:1px solid #eaf0f1;padding-top:18px;margin-top:21px}
.actions>.note,.actions>.muted{margin-right:auto}
.actions>.note{max-width:65%}
.pairs,.row-fields{display:grid;gap:13px;margin:21px 0}
.pairs>.link{justify-self:start;padding:2px 0}
.pair{display:flex;align-items:flex-end;gap:12px}
.pair .field:first-child{flex:2}
.pair .field:nth-child(2){flex:3}
.field{display:grid;gap:6px}
.field>span{font-size:13px;color:#425563;font-weight:600}
.card>.field{margin-top:16px}
.remove{font-size:20px;min-width:30px;min-height:42px;color:#78858d}
.remove:hover{color:#a23631}
.guide{margin:18px 0;display:grid;grid-template-columns:repeat(3,1fr);gap:16px}
.guide-step{display:grid;gap:5px;align-content:start}
.guide .badge{margin-bottom:5px}
.guide+.note{border-top:1px solid #eaf0f1;padding-top:16px}
.count,.provider,.tag{background:#edf2f5;color:#496070;padding:3px 9px;font-size:12px;border-radius:6px;line-height:1.5}
.count{font-family:var(--code);color:var(--brand);background:var(--mint)}
#search{margin:16px 0 12px;background:#f8fafb}
.tool-list{display:grid;gap:6px;max-height:min(46vh,440px);overflow:auto;scrollbar-width:thin;padding:3px;margin:0 -3px}
.tool-item{display:grid;padding:13px;gap:6px;border:1px solid #e4ebef;border-radius:10px;text-align:left;justify-content:stretch}
.tool-item[aria-pressed=true]{border-color:var(--brand);background:#f1faf6}
.schema{font-size:12px;font-weight:400;color:#5a6f80}
.provider{font:11px var(--code);color:#536571}
.trail{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:16px}
.group{margin-top:19px}
.group h3{margin-bottom:7px;color:#627687;font-weight:500}
.source{justify-content:stretch;display:grid;grid-template-columns:minmax(0,1fr) 19px;gap:4px 6px;text-align:left;border:1px solid #d9e7e5;background:#f8fcfb;width:100%;border-radius:9px;padding:12px;margin-top:6px}
.source .mono{font-size:12px;color:var(--brand)}
.source .value{max-height:112px;overflow:auto;scrollbar-width:thin}
.value{font-weight:500;white-space:pre-wrap}
.linkmark{grid-column:2;grid-row:1 / span 2;color:#18765d}
.arrow{color:#61988e}
.node{display:flex;gap:14px;padding:21px 0;border-bottom:1px solid var(--line)}
.wires{flex:1}
.wire{display:grid;grid-template-columns:minmax(0,1fr) 20px minmax(0,1fr);align-items:center;gap:8px;margin-top:10px}
.wire .mono,.path{background:#f0f5f7;padding:7px 10px;border-radius:6px}
.wire .mono:last-child{background:var(--mint);color:var(--brand)}
#back,.sub,.returns{margin-top:18px}
.sub{letter-spacing:.04em;color:var(--brand)}
.sub+.row-fields{margin-top:9px}
.path{display:block;user-select:all;margin:9px 0}
.return{display:grid;gap:8px;padding:13px;background:#f3f8f7;border-radius:10px;margin-top:8px}
dialog{max-width:min(420px,calc(100% - 28px));color:var(--ink)}
dialog::backdrop{background:#12263955}
footer{padding:20px 0 30px;color:#607384;font-size:12px}
@media(max-width:960px){
.wrap{width:calc(100% - 44px)}.grid{gap:16px}.card{padding:20px}
.bar{flex-wrap:wrap;height:auto;padding:14px 0}#progress{order:3;width:100%;justify-content:center}
}
@media(max-width:740px){
.wrap{width:calc(100% - 30px)}
.grid{grid-template-columns:minmax(0,1fr)}.brand{gap:7px;font-size:14px}.brand b{font-size:17px}
.heading{padding:23px 0 19px;gap:8px;align-items:flex-start}#subtitle{font-size:13px}#meter{display:block;text-align:right}
#rounds{font-size:15px}#goal{font-size:11px}#dots{margin:4px 0}#dots:before,#dots:after{width:25px}
#progress{gap:8px;justify-content:space-between}#progress li{font-size:12px;gap:4px}
#progress li+li:before{display:none}#progress i{height:19px;width:19px}
.privacy{display:none}.guide{grid-template-columns:1fr;gap:12px}
.guide-step{grid-template-columns:24px 1fr;align-items:center}.guide-step .badge{grid-row:1 / span 2}.guide-step p{grid-column:2}
.pair{gap:8px;position:relative;flex-wrap:wrap}.pair .field:first-child,.pair .field:nth-child(2){flex:1 0 100%}
.pair .remove{position:absolute;top:-11px;right:-7px}
.actions>.note{max-width:none}.actions .primary{width:100%}.actions{margin-top:17px;padding-top:15px}
.guide-step{gap:3px 9px}.card{padding:18px}.logo{width:28px;height:28px}
#side{gap:15px}#main{gap:15px}#clear{font-size:12px}
}
@media(prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
</style>
</head>
<body data-keep="${keepExamples}">
<fieldset id="workspace">
<header>
 <div class="bar wrap">
  <div class="brand"><svg aria-hidden="true" class="logo" viewBox="0 0 36 36" fill="none"><rect width="36" height="36" rx="10" fill="#006956"/><path d="M9 25V13l9 6 9-6v12M9 8l9 6 9-6" stroke="#ecfff8" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg><b>Any2MCP</b><span class="sep"></span>教学工作台</div>
  <ol id="progress" aria-label="教学阶段"><li><i>1</i>示例输入</li><li><i>2</i>逐步演示</li><li><i>3</i>验证发布</li><li><i>4</i>试运行</li></ol>
  <div class="mark"><span class="privacy">本地只读工具</span><button type="button" id="clear" class="link muted">清空记录</button></div>
 </div>
</header>
<div class="wrap">
 <div class="heading">
  <div><h1 id="title"></h1><p id="subtitle"></p></div>
  <div id="meter"><strong id="rounds"></strong><div><div id="dots"></div><span id="goal"></span></div></div>
 </div>
 <div id="status" role="status" aria-live="polite" hidden></div>
 <button class="secondary" id="retry" hidden type="button">重新连接</button>
 <div class="grid"><main id="main"></main><aside id="side" aria-label="本轮辅助信息"></aside></div>
 <footer>${keepExamples ? '此会话在发布时会另存任务输入与预期结果，供日后复验。' : '示例仅保留在本次会话中。'}请使用非敏感数据，实际调用会将选中的值交给已授权工具。</footer>
</div>
</fieldset>
<dialog id="confirm" aria-labelledby="confirm-title">
  <h2 id="confirm-title">清空教学记录？</h2><p class="note">将丢弃所有已录制的示例和当前进度，已发布的工具不受影响。</p>
  <div class="actions"><button id="cancel-clear" class="secondary" type="button" autofocus>取消</button><button id="confirm-clear" class="danger" type="button">确认清空</button></div>
</dialog>
<script>(${teachingApp.toString()})()</script>
</body></html>`
}
