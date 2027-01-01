type Candidate = {
  name: string
  title: string
  control: { kind: string; label: string; min?: number; max?: number; groups?: string[] }
}
type Example = { input: Record<string, string>; output: string }
type Suggestion = { controls: { name: string; title: string; reason: string }[]; finish?: string }

const words = (s: string) =>
  s
    .normalize('NFKC')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .replace(/([\p{Ll}\d])(\p{Lu})/gu, '$1 $2')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
const contains = (text: string, phrase: string) => (' ' + text + ' ').includes(' ' + phrase + ' ')
const sensitive =
  /\b(?:password|passphrase|secret|pin|otp|token|credentials?|api ?key|account|login|e ?mail|phone|address|url|files?|path|folder|command|script|shell|terminal|clipboard)\b|密码|令牌|口令|验证码|账号|邮箱|地址|文件|路径/
const action =
  /\b(?:copy|paste|cut|delete|remove|reset|clear|save|saved|open|close|exit|quit|send|submit|post|share|publish|upload|download|print|export|import|purchase|buy|pay|run|execute|install|settings|preferences|search)\b|删除|清空|保存|发送|提交|支付|上传|下载|导出|复制|粘贴|执行|设置|搜索/
const unsafe = (text: string) => sensitive.test(text) || action.test(text)
export function suitableForTrial(label: string, role: 'read' | 'write' = 'write') {
  const text = words(label)
  return (
    !(role === 'read' ? sensitive.test(text) : unsafe(text)) &&
    !/…|\.\.\.|[\p{Cc}\p{Cf}]/u.test(label)
  )
}
const decimal = (s: string) =>
  /^-?(?:0|[1-9]\d{0,9})(?:\.\d{1,6})?$/.test(s) && String(Number(s)) === s
const safeText =
  /^(?:join lines|split lines|sort lines|reverse lines|trim|trim whitespace|strip trailing spaces|tabs to spaces|(?:upper|lower|title|invert|toggle) ?case|capitalize|deduplicate lines)$/

// Only rank the supplied preview. A recommendation carries no grant and
// must still pass review, a real search and independent verification.
export function suggestControls(
  candidates: Candidate[],
  training: Example[],
  name: string,
): Suggestion | undefined {
  const task = words(name)
  const keys = Object.keys(training[0]?.input ?? {}).sort()
  if (
    !task ||
    unsafe(task) ||
    keys.length < 1 ||
    keys.length > 3 ||
    training.length < 2 ||
    training.length > 7 ||
    new Set(training.map((r) => r.output)).size < 2 ||
    training.some(
      (r) =>
        Object.keys(r.input).length !== keys.length || keys.some((k) => !Object.hasOwn(r.input, k)),
    ) ||
    candidates.length > 64 ||
    new Set(candidates.map((c) => c.name)).size !== candidates.length ||
    new Set(keys.map((key) => JSON.stringify(training.map((row) => row.input[key])))).size !==
      keys.length
  )
    return

  const safe = candidates.filter(
    ({ title, control: { label, kind, groups = [] } }) =>
      (kind !== 'menu' || groups.length > 0) &&
      title === [...groups, label].join(' › ') &&
      words(label) &&
      suitableForTrial(title),
  )
  const fields = safe.filter((c) => ['text', 'multiline', 'range'].includes(c.control.kind))
  if (!fields.length) return
  const actions = safe.filter((c) => ['menu', 'press'].includes(c.control.kind))
  const textActions = actions.filter((c) => {
    const phrase = words(c.control.label).replace(/^(?:all|to) /, '')
    return safeText.test(phrase) && contains(task, phrase)
  })
  const relevant = (title: string) =>
    words(title)
      .split(' ')
      .some((w) => contains(task, w))
  const controls: Suggestion['controls'] = []
  const add = ({ name, title }: Candidate, reason: string) => controls.push({ name, title, reason })
  for (const key of keys) {
    const alias = words(key)
    if (!alias || unsafe(alias)) return
    const values = training.map((r) => r.input[key]!)
    if (new Set(values).size < 2 || training.every((r) => r.input[key] === r.output)) return
    const numeric = values.every(decimal)
    const multiline = values.some((v) => /[\n\t]/.test(v))
    const ranked = fields
      .filter((c) => !multiline || c.control.kind === 'multiline')
      .map((c) => {
        const { label, kind, min, max } = c.control
        const title = words(c.title)
        const named = alias === words(label) || alias === title ? 2 : Number(contains(title, alias))
        const compatible =
          kind !== 'range' ||
          (numeric &&
            min !== undefined &&
            max !== undefined &&
            Number.isFinite(min) &&
            Number.isFinite(max) &&
            min < max &&
            values.every((v) => Number(v) >= min && Number(v) <= max))
        const preferred = numeric
          ? kind === 'range'
          : kind === (multiline || textActions.length ? 'multiline' : 'text')
        return { c, named, compatible, score: Number(preferred) * 2 + Number(relevant(title)) }
      })
    // A labelled input outside its declared domain must not silently fall
    // back to an unrelated field that happens to accept those samples.
    const named = Math.max(0, ...ranked.map((f) => f.named))
    const eligible = ranked.filter((f) => f.compatible && f.named === named)
    const best = Math.max(...eligible.map((f) => f.score))
    const winners = eligible.filter((f) => f.score === best)
    if (winners.length !== 1) return
    const field = winners[0]!.c
    if (controls.some((x) => x.name === field.name)) return
    add(field, named ? 'input-label' : 'input-domain')
  }
  const single = keys.length === 1 && fields.find((c) => c.name === controls[0]!.name)
  const zoom = actions.filter((c) => /^zoom (in|out)$/.test(words(c.control.label)))
  if (single && single.control.kind !== 'range' && textActions.length) {
    if (textActions.length !== 1) return
    const action = textActions[0]!
    const select = actions.filter(
      (c) =>
        words(c.control.label) === 'select all' &&
        c.control.groups?.[0] === action.control.groups?.[0],
    )
    if (select.length > 1) return
    if (select[0]) add(select[0], 'select-text')
    add(action, 'task-phrase')
  } else if (single && single.control.kind === 'range' && zoom.length && relevant(single.title)) {
    const direction = training.map((r) => Math.sign(Number(r.output) - Number(r.input[keys[0]!]!)))
    if (!direction.every((d) => d === direction[0] && Math.abs(d) === 1)) return
    const label = direction[0] === 1 ? 'zoom in' : 'zoom out'
    const commands = zoom.filter((c) => words(c.control.label) === label)
    if (commands.length !== 1) return
    add(commands[0]!, 'numeric-direction')
  } else {
    const form = actions.filter((c) =>
      /^(calculate|compute|convert|preview)$/.test(words(c.control.label)),
    )
    const matches = form.filter((c) => contains(task, words(c.control.label)))
    const possible = matches.length ? matches : form
    if (possible.length > 1) return
    if (possible[0]) add(possible[0], 'form-action')
  }
  return { controls }
}
