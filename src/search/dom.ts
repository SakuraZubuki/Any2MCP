// Serialized by Playwright into the isolated document. Page JavaScript stays disabled.
type Observation =
  { phase: 'form'; label?: string | null; filled?: Record<string, string> } | { phase: 'results' }

export function observeSearch(request: Observation) {
  const text = (s: string) => s.normalize('NFC').replace(/\s+/gu, ' ').trim()
  const error = (code: string) => ({ kind: 'error' as const, code })
  function visible(node: HTMLElement) {
    if (
      node.closest('[hidden],[inert],[aria-hidden="true" i],noscript') ||
      !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
      node.isContentEditable ||
      !node.offsetWidth ||
      !node.offsetHeight
    )
      return false
    for (let e: HTMLElement | null = node; e; e = e.parentElement) {
      const style = getComputedStyle(e)
      const box = e.getBoundingClientRect()
      if (
        style.clipPath !== 'none' ||
        style.clip !== 'auto' ||
        style.fontSize === '0px' ||
        (box.width && box.right <= 0) ||
        (box.height && box.bottom <= 0) ||
        [style.color, style.webkitTextFillColor].some((v) => /^rgba\(.*?, 0\)$/.test(v))
      )
        return false
    }
    return true
  }
  function read(node: HTMLElement) {
    if (!visible(node)) return null
    for (const e of node.querySelectorAll('*')) {
      if (
        !(e instanceof HTMLElement) ||
        !/^(A|ABBR|B|CODE|EM|I|MARK|S|SMALL|SPAN|STRONG|SUB|SUP|TIME|U)$/.test(e.tagName) ||
        !visible(e)
      )
        return null
    }
    return text(node.innerText)
  }
  if (document.querySelector('base,meta[http-equiv="refresh" i],iframe,frame'))
    return error('SEARCH_PAGE')
  if (request.phase === 'form') {
    const all = Array.from(document.querySelectorAll('form'))
    const forms = all.filter(
      (f) =>
        visible(f) &&
        (request.label == null || text(f.getAttribute('aria-label') ?? '') === request.label),
    )
    const form = forms[0]
    if (!form || forms.length !== 1) return error('SEARCH_FORM')
    const action = new URL(form.action)
    if (
      action.origin !== location.origin ||
      action.href !== location.origin + action.pathname ||
      action.pathname === location.pathname ||
      (form.getAttribute('method') ?? 'get').toLowerCase() !== 'get' ||
      form.method !== 'get' ||
      (form.target && form.target !== '_self') ||
      form.noValidate ||
      (form.acceptCharset && form.acceptCharset.toLowerCase() !== 'utf-8') ||
      form.enctype !== 'application/x-www-form-urlencoded'
    )
      return error('SEARCH_ACTION')

    const controls = Array.from(
      form.querySelectorAll('input,button,textarea,select,object,output,fieldset'),
    )
    if (controls.length !== form.elements.length || controls.length < 2 || controls.length > 5)
      return error('SEARCH_CONTROL')
    let button = ''
    const inputs = [],
      labels = [],
      types = [],
      required = []
    for (const [i, el] of controls.entries()) {
      if (
        !(el instanceof HTMLInputElement || el instanceof HTMLButtonElement) ||
        el.form !== form ||
        form.elements[i] !== el ||
        !visible(el) ||
        el.matches(':disabled') ||
        el.matches(
          '[form],[formaction],[formmethod],[formtarget],[formnovalidate],[formenctype],[dirname]',
        )
      )
        return error('SEARCH_CONTROL')
      if (el.type === 'submit') {
        if (button || el.name) return error('SEARCH_BUTTON')
        button = (el instanceof HTMLInputElement ? text(el.value) : read(el)) ?? ''
        if (!button) return error('SEARCH_BUTTON')
        continue
      }
      if (
        !(el instanceof HTMLInputElement) ||
        !['text', 'search'].includes(el.type) ||
        el.readOnly ||
        el.hasAttribute('pattern') ||
        el.hasAttribute('list') ||
        (el.hasAttribute('value') && el.defaultValue !== '') ||
        el.value !== (request.filled?.[el.name] ?? '') ||
        !['', 'on', 'off'].includes((el.getAttribute('autocomplete') ?? '').toLowerCase()) ||
        (el.hasAttribute('type') && el.getAttribute('type')?.toLowerCase() !== el.type)
      )
        return error('SEARCH_CONTROL')
      const title = el.getAttribute('aria-label')
      const hasLabel = el.labels?.length === 1 && visible(el.labels[0]!)
      const label = hasLabel ? text(el.labels![0]!.innerText) : text(title ?? '')
      if (!label || (el.labels?.length && !hasLabel) || (title && text(title) !== label))
        return error('SEARCH_LABEL')
      const semantic = [el.id, el.name, el.placeholder, label]
        .join(' ')
        .normalize('NFKC')
        .toLowerCase()
      if (
        /password|passwd|passcode|passphrase|secret|token|auth(?!or)|session|credential|api.?key|credit.?card|\botp\b|\bpwd\b|e.?mail|user.?name|login|private.?key|密码|口令|登录|凭据|验证码|密钥|令牌|邮箱|账号|银行卡|身份证/.test(
          semantic,
        )
      )
        return error('SEARCH_CONTROL')
      const max = el.maxLength < 0 ? 256 : Math.min(el.maxLength, 256)
      inputs.push({ name: el.name, min: Math.max(1, el.minLength), max })
      labels.push(label)
      types.push(el.type)
      required.push(el.required)
    }
    if (!button || !inputs.length) return error('SEARCH_BUTTON')
    return {
      kind: 'form' as const,
      index: all.indexOf(form),
      shape: {
        form: form.hasAttribute('aria-label') ? text(form.getAttribute('aria-label')!) : null,
        action: action.pathname,
        button,
        inputs,
        labels,
        types,
        required,
      },
    }
  }

  const tables = Array.from(document.querySelectorAll('table')).filter(visible)
  const table = tables[0]
  if (
    tables.length !== 1 ||
    !table?.caption ||
    table.tBodies.length > 1 ||
    table.tFoot ||
    table.querySelector('table,colgroup') ||
    table.querySelectorAll('caption').length !== 1 ||
    table.querySelectorAll('thead').length > 1 ||
    (table.tHead && table.tHead.rows.length !== 1)
  )
    return error('SEARCH_RESULTS')
  const caption = read(table.caption)
  const header = table.rows[0]
  if (
    !caption ||
    !header ||
    !visible(header) ||
    header.cells.length < 1 ||
    header.cells.length > 14
  )
    return error('SEARCH_RESULTS')
  const headings: string[] = []
  for (const cell of header.cells) {
    const title = read(cell)
    if (
      !title ||
      cell.tagName !== 'TH' ||
      cell.colSpan !== 1 ||
      cell.rowSpan !== 1 ||
      (cell.scope && cell.scope !== 'col')
    )
      return error('SEARCH_RESULTS')
    headings.push(title)
  }
  if (table.rows.length > 51) return error('SEARCH_LIMIT')
  const rows: string[][] = []
  for (const row of Array.from(table.rows).slice(1)) {
    if (!visible(row) || row.cells.length !== headings.length) return error('SEARCH_ROW')
    const values: string[] = []
    for (const cell of row.cells) {
      if (cell.tagName !== 'TD' || cell.colSpan !== 1 || cell.rowSpan !== 1)
        return error('SEARCH_ROW')
      const value = read(cell)
      if (value === null || /[\p{Cc}\p{Cf}]/u.test(value)) return error('SEARCH_CELL')
      if (value.length > 1024) return error('SEARCH_LIMIT')
      values.push(value)
    }
    if (values.every((v) => !v)) return error('SEARCH_ROW')
    rows.push(values)
  }
  return { kind: 'results' as const, caption, headings, rows }
}
