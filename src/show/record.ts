import type { selectors } from '../widget/dom.js'

type Sample = { values: string[]; expected: string; button: number; output: number }
type Recording = { samples: Sample[] } | { error: string } | { ready: true }

// Evaluated in the isolated page. The only per-input event state is a "touched"
// bit. Read bounded numbers on a trusted button click, never individual keys.
export function record({
  sel,
  probe,
}: {
  sel: typeof selectors
  probe: boolean
}): Recording | Promise<Recording> {
  const fields = Array.from(document.querySelectorAll<HTMLInputElement>(sel.inputs))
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
  function allowed() {
    return (
      fields.length >= 1 &&
      fields.length <= 3 &&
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
        (el) =>
          el instanceof HTMLInputElement &&
          el.type === 'number' &&
          !el.readOnly &&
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
    fields.some((f) => f.value !== '' || f.defaultValue !== '') ||
    displays.some((d) => /\d/.test(d.innerText)) ||
    document.querySelector('[data-any2mcp-show]')
  )
    return { error: 'SHOW_SURFACE' }
  if (probe) return { ready: true }

  return new Promise<Recording>((resolve) => {
    const samples: Sample[] = []
    const touched = new Set<HTMLInputElement>()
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
        '/3 · 仅填写虚构数字，逐项更换，再点击同一计算按钮。页面字段依次对应 ' +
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
    for (const field of fields)
      field.addEventListener(
        'input',
        (event) => {
          if (!event.isTrusted || pending) return fail('SHOW_ORDER')
          touched.add(field)
        },
        options,
      )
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
          if (fields.some((f) => !f.validity.valid || !number.test(f.value)))
            return reject('SHOW_NUMBERS')
          const values = fields.map((f) => f.value)
          if (
            samples.some((s) => s.values.every((v, i) => Number(v) === Number(values[i]))) ||
            (samples.length === 1 &&
              samples[0]!.values.some((v, i) => Number(v) === Number(values[i])))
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
          next()
        },
        options,
      )
    if (!allowed()) fail('SHOW_SURFACE')
  })
}
