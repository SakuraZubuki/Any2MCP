import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Page } from 'playwright-core'
import { wizardText } from './contract.js'
import { WidgetFailure } from '../widget/page.js'

export type Stage = {
  digest: string
  fields: { kind: 'number' | 'text' | 'select'; choices: string[] }[]
  buttons: number
  displays: string[]
}

const selectors = { fields: 'input,select', buttons: 'button', displays: 'output,[role="status"]' }

// Runs in the isolated calculator. Only fixed selectors, never a locator from
// the document or a learned route. Only [hidden] can hold inactive panels.
function observe({ sel, expected }: { sel: typeof selectors; expected: string[] }) {
  function checkLayout(ok: unknown): asserts ok {
    if (!ok) throw new Error()
  }
  checkLayout(document.querySelectorAll('*').length <= 4096)
  checkLayout(
    !document.querySelector(
      'base,meta[http-equiv],script[src],iframe,frame,object,embed,link,textarea,[contenteditable],a,area,img,video,audio,form,[form],[formaction],[formmethod],[formtarget],[popovertarget],dialog',
    ),
  )
  const controls = [sel.fields, sel.buttons, sel.displays].join(',')
  const safe = (s: string) =>
    !/password|passwd|passcode|passphrase|secret|token|credential|api.?key|credit.?card|cc.?num|otp|pwd|e.?mail|username|login|private.?key|cookie|phone|passport|密码|口令|登录|凭据|验证码|密钥|令牌|邮箱|账号|银行卡|身份证|电话|手机/i.test(
      s.normalize('NFKC'),
    )
  const visible = (el: HTMLElement, empty = false) => {
    const css = getComputedStyle(el)
    return (
      !el.closest('[hidden],[inert],[aria-hidden=true i]') &&
      el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
      (empty || (el.offsetHeight > 0 && el.offsetWidth > 0)) &&
      css.fontSize !== '0px' &&
      !/^rgba\(.*?, 0\)$/.test(css.color)
    )
  }
  // Label text excludes embedded controls, option text and result content.
  const labelText = (el: HTMLElement, includeHidden = false) => {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const words: string[] = []
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const parent = n.parentElement!
      if (!parent.closest(controls + ',script,style') && (includeHidden || visible(parent)))
        words.push(n.textContent!)
    }
    return words.join('').replace(/\s+/g, ' ').trim()
  }
  type Control = HTMLInputElement | HTMLSelectElement | HTMLButtonElement | HTMLOutputElement
  const identity = (el: Control | HTMLElement) => {
    const aria = el.getAttribute('aria-label')?.trim() ?? ''
    const labels = 'labels' in el ? Array.from(el.labels ?? [], (l) => labelText(l)) : []
    const meta = [
      el.id,
      el.getAttribute('name'),
      el.title,
      aria,
      el.getAttribute('placeholder'),
      ...labels,
    ]
    checkLayout(meta.join(' ').length <= 1024 && safe(meta.join(' ')))
    return { aria, labels, meta }
  }
  function active<T extends HTMLElement>(selector: string, check: (el: T) => void) {
    const all = Array.from(document.querySelectorAll<T>(selector))
    checkLayout(all.length <= 48)
    const list = all
      .map((el, index) => {
        check(el)
        checkLayout(!el.parentElement?.closest(controls))
        if (el.closest('[hidden]')) {
          // A stylesheet can override the default [hidden] display rule.
          checkLayout(!el.checkVisibility())
          return null
        }
        checkLayout(visible(el, selector === sel.displays && !el.textContent?.trim()))
        checkLayout(!el.matches(':disabled,[aria-disabled=true i]'))
        return { el, index }
      })
      .filter((v) => v !== null)
    checkLayout(list.length <= 3)
    return list
  }
  const fields = active<HTMLInputElement | HTMLSelectElement>(sel.fields, (el) => {
    checkLayout(
      !el.hasAttribute('pattern') &&
        !el.hasAttribute('list') &&
        ['', 'off'].includes(el.getAttribute('autocomplete')?.toLowerCase() ?? ''),
    )
    checkLayout(
      el instanceof HTMLSelectElement
        ? !el.multiple && el.size <= 1
        : ['text', 'number'].includes((el.getAttribute('type') ?? 'text').toLowerCase()) &&
            !el.readOnly,
    )
    checkLayout(
      safe(
        [
          el.id,
          el.name,
          el.title,
          el.getAttribute('aria-label'),
          el.getAttribute('placeholder'),
          ...Array.from(el.labels ?? [], (l) => labelText(l, true)),
        ].join(' '),
      ),
    )
  })
  const buttons = active<HTMLButtonElement>(sel.buttons, (el) => checkLayout(el.type === 'button'))
  const displays = active<HTMLElement>(sel.displays, (el) => {
    checkLayout(!el.matches(sel.fields + ',' + sel.buttons) && !el.querySelector(controls))
  })
  const descriptors = fields.map(({ el }) => {
    const { aria, labels, meta } = identity(el)
    checkLayout(aria || labels.some(Boolean))
    if (el instanceof HTMLSelectElement) {
      checkLayout(el.options.length <= 64)
      const options = Array.from(el.options, (o) => {
        checkLayout(
          !o.closest('[hidden]') &&
            o.label.length <= 256 &&
            o.value.length <= 256 &&
            (!o.value || o.label.trim()) &&
            getComputedStyle(o).display !== 'none',
        )
        return { value: o.value, label: o.label, disabled: o.matches(':disabled') }
      })
      const choices = options.filter((o) => !o.disabled && o.value).map((o) => o.value)
      checkLayout(choices.length && new Set(options.map((o) => o.value)).size === options.length)
      return { kind: 'select' as const, choices, options, meta, required: el.required }
    }
    const kind = el.type === 'number' ? ('number' as const) : ('text' as const)
    return {
      kind,
      choices: [],
      meta,
      required: el.required,
      min: el.min,
      max: el.max,
      step: el.step,
      minLength: el.minLength,
      maxLength: el.maxLength,
    }
  })
  const layout = {
    fields: descriptors,
    buttons: buttons.map(({ el }) => {
      const text = el.innerText.trim()
      checkLayout(text && text.length <= 120 && safe(text))
      return { meta: identity(el).meta, text }
    }),
    displays: displays.map(({ el }) => ({
      meta: identity(el).meta,
      tag: el.tagName,
      role: el.getAttribute('role'),
      for: el.getAttribute('for'),
    })),
  }
  return {
    layout,
    indices: fields.map((v) => v.index),
    buttons: buttons.map((v) => v.index),
    blank: fields.every(
      ({ el }, i) => i < expected.length || el instanceof HTMLSelectElement || el.value === '',
    ),
    valid: fields.every(
      ({ el }, i) => i >= expected.length || (el.value === expected[i] && el.validity.valid),
    ),
    displays: displays.map(({ el }) => {
      checkLayout(el.innerText.length <= 4096)
      return el.innerText.trim()
    }),
  }
}

async function snapshot(page: Page, expected: string[] = []) {
  const seen = await page.evaluate(observe, { sel: selectors, expected }).catch(() => {
    throw new WidgetFailure('WIZARD_LAYOUT')
  })
  const stage: Stage = {
    digest: createHash('sha256').update(JSON.stringify(seen.layout)).digest('hex'),
    fields: seen.layout.fields.map(({ kind, choices }) => ({ kind, choices })),
    buttons: seen.buttons.length,
    displays: seen.displays,
  }
  return { stage, seen }
}

function requireStage({ stage, seen }: Awaited<ReturnType<typeof snapshot>>) {
  if (
    !seen.blank ||
    (!stage.buttons && (stage.fields.length || !stage.displays.length)) ||
    stage.fields.some((f) => f.choices.some((v) => !wizardText.safeParse(v).success))
  )
    throw new WidgetFailure('WIZARD_STAGE')
  return stage
}

async function stable(page: Page, previous?: string): Promise<Stage> {
  // A click may replaceChildren immediately or leave the old panel visible
  // until a short timer fires. Never act on the transient intermediate DOM.
  for (let attempt = 0; ; attempt++) {
    const first = await snapshot(page)
    if (
      previous &&
      (first.stage.digest === previous || (!first.stage.buttons && !first.stage.displays.length))
    ) {
      if (attempt >= 8) throw new WidgetFailure('WIZARD_CHANGED')
      await page.waitForTimeout(20)
      continue
    }
    const stage = requireStage(first)
    await page.waitForTimeout(65)
    const next = requireStage(await snapshot(page))
    if (!isDeepStrictEqual(stage, next)) throw new WidgetFailure('WIZARD_CHANGED')
    return next
  }
}

export async function readStage(page: Page): Promise<Stage> {
  try {
    return await stable(page)
  } catch (error) {
    if (error instanceof WidgetFailure) throw error
    throw new WidgetFailure('WIZARD_STAGE')
  }
}

export async function playStage(
  page: Page,
  stage: Stage,
  values: string[],
  button: number,
): Promise<Stage | null> {
  try {
    const verify = async (expected: string[]) => {
      const now = await snapshot(page, expected)
      if (
        now.stage.digest !== stage.digest ||
        !isDeepStrictEqual(now.stage.fields, stage.fields) ||
        now.stage.buttons !== stage.buttons ||
        !now.seen.blank
      )
        throw new WidgetFailure('WIZARD_CHANGED')
      return now.seen
    }
    let current = await verify([])
    if (
      values.length !== stage.fields.length ||
      !Number.isInteger(button) ||
      button < 0 ||
      button >= stage.buttons
    )
      throw new WidgetFailure('WIZARD_STAGE')
    for (const [i, value] of values.entries()) {
      const f = current.layout.fields[i]!
      if (
        !wizardText.safeParse(value).success ||
        (f.kind === 'select'
          ? !f.choices.includes(value)
          : value.length < f.minLength ||
            (f.maxLength >= 0 && value.length > f.maxLength) ||
            (f.kind === 'number' &&
              (!/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) ||
                !Number.isFinite(Number(value)))))
      )
        return null
    }
    for (const [i, value] of values.entries()) {
      const field = page.locator(selectors.fields).nth(current.indices[i]!)
      if (current.layout.fields[i]!.kind === 'select') await field.selectOption({ value })
      else await field.fill(value)
      await field.blur()
      current = await verify(values.slice(0, i + 1))
      if (!current.valid) return null
    }
    await page.locator(selectors.buttons).nth(current.buttons[button]!).click()
    return await stable(page, stage.digest)
  } catch (error) {
    if (error instanceof WidgetFailure) throw error
    throw new WidgetFailure('WIZARD_CHANGED')
  }
}
