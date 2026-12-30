import type { selectors } from '../widget/dom.js'

type Sample = { values: string[]; expected: string; button: number; output: number }
type Field = HTMLInputElement | HTMLSelectElement
export type Menu = { title: string; options: [string, string][] }
type Recording =
  { samples: Sample[] } | { error: string } | { ready: true; menus?: (Menu | null)[] }

// Evaluated in the isolated page. Track edits and selected indexes only.
// Read bounded sample values on a trusted button click, never individual keys.
export function record({
  sel,
  probe,
  baseline,
}: {
  sel: typeof selectors
  probe: boolean | 'filled'
  baseline?: (Menu | null)[]
}): Recording | Promise<Recording> {
  const fields = Array.from(document.querySelectorAll<Field>(sel.inputs))
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(sel.buttons))
  const displays = Array.from(document.querySelectorAll<HTMLElement>(sel.outputs))
  const sensitive =
    /password|passwd|passcode|passphrase|secret|token|credential|api.?key|credit|card|otp|pwd|e.?mail|user.?name|login|private|cookie|phone|tel\b|passport|pin\b|auth|verification|account|address|ssn|payment|密码|口令|登录|凭据|验证码|密钥|令牌|邮箱|账号|账户|银行卡|卡号|身份证|电话|手机|地址|认证|支付/i
  const number = /^-?(?:0|[1-9]\d{0,3})(?:\.\d{1,2})?$/
  const answer =
    /^-?(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?(?: ?(?:units?|items?|kg|g|cm|m|pcs|%|件|个|盒|箱|千克|米))?$/i
  function visible(el: HTMLElement) {
    if (
      !el.isConnected ||
      el.closest('[hidden],[inert],[aria-hidden=true i]') ||
      !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    )
      return false
    const rect = el.getBoundingClientRect()
    if (
      rect.width < 4 ||
      rect.height < 4 ||
      rect.left < 0 ||
      rect.top < 0 ||
      rect.right > innerWidth ||
      rect.bottom > innerHeight
    )
      return false
    for (let ancestor: HTMLElement | null = el; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor)
      if (
        style.opacity !== '1' ||
        style.clipPath !== 'none' ||
        style.filter !== 'none' ||
        style.maskImage !== 'none'
      )
        return false
    }
    const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    const style = getComputedStyle(el)
    return (
      !!top &&
      el.contains(top) &&
      parseFloat(style.fontSize) >= 8 &&
      parseFloat(style.textIndent) >= 0 &&
      style.color !== style.backgroundColor &&
      !/^rgba\(.*?, 0\)$/.test(style.color)
    )
  }
  function stable<T extends HTMLElement>(items: T[], selector: string) {
    const current = Array.from(document.querySelectorAll(selector))
    return (
      current.length === items.length &&
      items.every(
        (el, i) =>
          current[i] === el &&
          visible(el) &&
          !el.matches(':disabled') &&
          !sensitive.test(
            Array.from(el.attributes, (a) => a.name + ' ' + a.value)
              .join(' ')
              .normalize('NFKC'),
          ),
      )
    )
  }
  // Strict, finite public codes only. Never infer the code from free text.
  // The snapshot excludes current selection and includes the placeholder.
  function menu(el: HTMLSelectElement): Menu | null {
    if (
      el.multiple ||
      !el.required ||
      ![null, '1'].includes(el.getAttribute('size')) ||
      el.labels.length !== 1 ||
      el.options.length < 3 ||
      el.options.length > 17 ||
      el.children.length !== el.options.length
    )
      return null
    const label = el.labels[0]!
    const title = (
      label.contains(el) ? label.innerText.replace(el.innerText, '') : label.innerText
    ).trim()
    if (!title || title.length > 120 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(title)) return null
    const options: Menu['options'] = []
    const codes = new Set<string>(),
      captions = new Set<string>()
    for (const [i, option] of Array.from(el.options).entries()) {
      const code = option.value
      const caption = option.textContent ?? ''
      const key = caption.normalize('NFKC').toLowerCase()
      const style = getComputedStyle(option)
      if (
        option.parentElement !== el ||
        option.childElementCount ||
        Array.from(option.attributes).some(
          (a) => !['value', 'disabled', 'selected'].includes(a.name),
        ) ||
        !option.hasAttribute('value') ||
        option.disabled !== (i === 0) ||
        option.defaultSelected !== (i === 0) ||
        style.display === 'none' ||
        style.visibility !== 'visible' ||
        style.opacity !== '1' ||
        parseFloat(style.fontSize) < 8 ||
        /^rgba\(.*?, 0\)$/.test(style.color) ||
        (i === 0 ? code !== '' : !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(code)) ||
        !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} _-]{0,47}$/u.test(caption) ||
        caption !== caption.trim() ||
        /\d{6}/.test(code + ' ' + key) ||
        sensitive.test(key) ||
        sensitive.test(code) ||
        codes.has(code.toLowerCase()) ||
        captions.has(key)
      )
        return null
      codes.add(code.toLowerCase())
      captions.add(key)
      options.push([code, caption])
    }
    return { title, options }
  }
  if (!fields.length || fields.length > 3) return { error: 'SHOW_SURFACE' }
  const mixed = fields.some((el) => el instanceof HTMLSelectElement)
  const menus = fields.map((el) => (el instanceof HTMLSelectElement ? menu(el) : null))
  function allowed() {
    return (
      fields.some((el) => el instanceof HTMLInputElement) &&
      buttons.length >= 1 &&
      buttons.length <= 4 &&
      displays.length >= 1 &&
      displays.length <= 4 &&
      !document.querySelector(
        'a,area,iframe,object,embed,textarea,[contenteditable],[aria-labelledby],[aria-describedby],input:not([type="number" i])',
      ) &&
      stable(fields, sel.inputs) &&
      stable(buttons, sel.buttons) &&
      stable(displays, sel.outputs) &&
      fields.every(
        (el, i) =>
          (el instanceof HTMLInputElement
            ? el.type === 'number' && !el.readOnly
            : !!menus[i] && JSON.stringify(menu(el)) === JSON.stringify(menus[i])) &&
          !el.hasAttribute('list') &&
          !el.hasAttribute('pattern') &&
          ['', 'off'].includes(el.autocomplete) &&
          (el.getAttribute('aria-label')?.trim() || el.labels?.length) &&
          Array.from(el.labels ?? []).every(
            (l) => visible(l) && !sensitive.test(l.innerText.normalize('NFKC')),
          ),
      ) &&
      buttons.every(
        (b) =>
          b.type !== 'reset' &&
          (!b.form || b.type === 'button') &&
          !sensitive.test(b.innerText.normalize('NFKC')),
      ) &&
      displays.every(
        (d) =>
          !d.childElementCount &&
          !d.closest('button,label') &&
          d.innerText.length <= 64 &&
          !sensitive.test(d.innerText.normalize('NFKC')),
      )
    )
  }
  if (
    !allowed() ||
    (baseline && JSON.stringify(baseline) !== JSON.stringify(menus)) ||
    (probe !== 'filled' &&
      (fields.some(
        (f) =>
          f.value !== '' ||
          (f instanceof HTMLInputElement ? f.defaultValue !== '' : f.selectedIndex !== 0),
      ) ||
        displays.some((d) => /\d/.test(d.innerText)))) ||
    document.querySelector('[data-any2mcp-show]')
  )
    return { error: 'SHOW_SURFACE' }
  if (probe) return mixed ? { ready: true, menus } : { ready: true }

  return new Promise<Recording>((resolve) => {
    const samples: Sample[] = []
    const touched = new Set<Field>()
    const selected = new Map<HTMLSelectElement, number>()
    const notice = document.createElement('div')
    notice.setAttribute('role', 'note')
    notice.style.cssText =
      'all:initial;display:block;box-sizing:border-box;padding:12px 16px;background:#173830;color:white;font:16px/1.5 system-ui;pointer-events:none'
    document.body.prepend(notice)
    const next = () => {
      notice.dataset.any2mcpShow = String(samples.length + 1)
      notice.textContent =
        'Any2MCP · ' +
        (samples.length + 1) +
        '/3 · 仅填写虚构数字' +
        (mixed ? '，重新选择每个下拉项' : '') +
        '，逐项更换，再点击同一计算按钮。页面字段依次对应 ' +
        fields.map((_, i) => 'field' + (i + 1)).join('、') +
        '。关闭窗口可取消。'
    }
    next()
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    const finish = (result: Recording) => {
      controller.abort()
      notice.remove()
      resolve(result)
    }
    const fail = (error: string) => finish({ error })
    let pending: { values: string[]; button: number; before: string[] } | undefined
    for (const field of fields) {
      field.addEventListener(
        'input',
        (event) => {
          if (!event.isTrusted || pending) return fail('SHOW_ORDER')
          if (field instanceof HTMLSelectElement) {
            touched.delete(field)
            selected.set(field, field.selectedIndex)
          } else touched.add(field)
        },
        options,
      )
      if (field instanceof HTMLSelectElement)
        field.addEventListener(
          'change',
          (event) => {
            if (
              !event.isTrusted ||
              pending ||
              field.selectedIndex < 1 ||
              selected.get(field) !== field.selectedIndex
            )
              return fail('SHOW_ORDER')
            touched.add(field)
          },
          options,
        )
    }
    for (const [button, control] of buttons.entries())
      control.addEventListener(
        'click',
        (event) => {
          const reject = (code: string) => {
            event.preventDefault()
            event.stopImmediatePropagation()
            fail(code)
          }
          if (!event.isTrusted || pending || touched.size !== fields.length || !allowed())
            return reject('SHOW_ORDER')
          if (samples.length && button !== samples[0]!.button) return reject('SHOW_ROUTE')
          if (
            fields.some(
              (f) =>
                f instanceof HTMLSelectElement &&
                (!f.validity.valid || f.selectedIndex !== selected.get(f)),
            )
          )
            return reject('SHOW_ORDER')
          if (
            fields.some(
              (f) => f instanceof HTMLInputElement && (!f.validity.valid || !number.test(f.value)),
            )
          )
            return reject('SHOW_NUMBERS')
          const values = fields.map((f) => f.value)
          const same = (v: string, i: number) =>
            fields[i] instanceof HTMLSelectElement
              ? v === values[i]
              : Number(v) === Number(values[i])
          if (
            samples.some((s) => s.values.every(same)) ||
            (samples.length === 1 && samples[0]!.values.some(same))
          )
            return reject('SHOW_REPEAT')
          pending = { button, values, before: displays.map((d) => d.innerText.trim()) }
          notice.textContent =
            'Any2MCP · ' + (samples.length + 1) + '/3 · 请点击要返回的数字结果。只采纳选中的结果。'
        },
        options,
      )
    for (const [output, display] of displays.entries())
      display.addEventListener(
        'click',
        (event) => {
          event.preventDefault()
          event.stopImmediatePropagation()
          if (
            !event.isTrusted ||
            !pending ||
            !allowed() ||
            fields.some((f, i) => f.value !== pending!.values[i])
          )
            return fail('SHOW_ORDER')
          if (samples.length && output !== samples[0]!.output) return fail('SHOW_ROUTE')
          const expected = display.innerText.trim()
          if (
            !answer.test(expected) ||
            expected === pending.before[output] ||
            (samples.length === 1 && expected === samples[0]!.expected)
          )
            return fail('SHOW_RESULT')
          samples.push({ button: pending.button, values: pending.values, output, expected })
          if (samples.length === 3) return finish({ samples })
          pending = undefined
          touched.clear()
          selected.clear()
          next()
        },
        options,
      )
    if (!allowed()) fail('SHOW_SURFACE')
  })
}
