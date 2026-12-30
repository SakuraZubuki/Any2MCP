import type { FlowInput, FlowStep, FlowClick } from './flow-contract.js'

// Evaluated by Playwright in a fresh test context. Keep this self-contained:
// only step and input metadata persist. Reload verification uses the transient receipt.
export function flowProbe({ record, tags }: { record: boolean; tags: readonly string[] }) {
  function visible(el: Element) {
    return !!el.getClientRects().length && getComputedStyle(el).visibility === 'visible'
  }
  function count(tag: string, value: string) {
    return Array.from(document.getElementsByTagName(tag)).filter(
      (el) => visible(el) && el.textContent === value,
    ).length
  }
  function caption(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) {
    const label = el.labels?.[0]
    const copy = label?.cloneNode(true) as HTMLElement | undefined
    copy?.querySelectorAll('input,textarea,select').forEach((e) => e.remove())
    return (
      el.getAttribute('aria-label') ||
      copy?.textContent ||
      el.getAttribute('placeholder') ||
      el.name
    ).trim()
  }
  function field(el: Element): FlowInput {
    if (
      !(
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement
      ) ||
      el.disabled ||
      !visible(el) ||
      !el.isConnected
    )
      throw new Error('Unsupported field')
    const title = caption(el)
    const locator = el.name
      ? 'name'
      : el.getAttribute('placeholder') === title
        ? 'placeholder'
        : 'label'
    const name =
      el.name ||
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
    if (
      !title ||
      !name ||
      /password|passcode|secret|token|one-time-code|cc-number|credit.card/i.test(
        [title, el.name, el.autocomplete].join(' '),
      )
    )
      throw new Error('Unsupported sensitive or unlabelled field')
    if (el instanceof HTMLSelectElement) {
      if (el.multiple) throw new Error('Only single selection is supported')
      const available = Array.from(el.options).filter((o) => o.value && !o.matches(':disabled'))
      return {
        name,
        kind: 'select',
        locator,
        caption: title,
        min: 1,
        max: 64,
        choices: available.map((o) => o.value),
        options: available.map((o) => o.label.trim()),
      }
    }
    if ((el instanceof HTMLInputElement && (el.type !== 'text' || el.pattern)) || el.readOnly)
      throw new Error('Expected an editable text field')
    return {
      name,
      kind: el instanceof HTMLInputElement ? 'input' : 'textarea',
      locator,
      caption: title,
      min: Math.max(1, el.minLength),
      max: el.maxLength < 0 ? 4096 : Math.min(4096, el.maxLength),
    }
  }
  function click(el: Element): FlowClick {
    if (
      !(el instanceof HTMLButtonElement) ||
      !['button', 'submit'].includes(el.type) ||
      el.disabled ||
      el.hasAttribute('formaction') ||
      el.hasAttribute('formmethod') ||
      el.hasAttribute('formtarget') ||
      !visible(el)
    )
      throw new Error('Expected an ordinary button')
    const action = el.form ? new URL(el.form.action) : null
    if (
      action &&
      (action.origin !== location.origin || action.href !== location.origin + action.pathname)
    )
      throw new Error('Expected a same-origin form action')
    return {
      action: 'click',
      button: (el.getAttribute('aria-label') || el.innerText).trim(),
      kind: el.type as FlowClick['kind'],
      form:
        el.form && action
          ? { path: action.pathname, method: el.form.method as 'get' | 'post' }
          : null,
    }
  }

  const steps: FlowStep[] = []
  const inputs: FlowInput[] = []
  const values = new Map<string, string>()
  const present = new Set<string>()
  let finish!: () => void
  let receipt = ''
  let done = false,
    error = '',
    tag = '',
    matches: string[] = []
  const result = new Promise<void>((resolve) => {
    finish = resolve
  })
  function complete(reason = '') {
    done = true
    error = reason
    finish()
  }
  function remember(input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) {
    const def = field(input)
    const prev = steps.at(-1)
    if (prev?.action === 'set' && prev.name === def.name) {
      if (JSON.stringify(def) !== JSON.stringify(inputs.at(-1)))
        throw new Error('Field changed while editing')
    } else {
      if (values.has(def.name)) throw new Error('Complete each field once before moving on')
      inputs.push(def)
      steps.push({ action: 'set', name: def.name })
    }
    values.set(def.name, input.value)
  }
  function beforeAction() {
    present.clear()
    for (const [key, value] of values) {
      if (!value.trim()) throw new Error('A parameter must be nonempty')
      for (const tag of tags) if (count(tag, value) > 0) present.add(tag + '.' + key)
    }
  }
  function selectResult(el: Element) {
    tag = el.localName
    const text = el.textContent
    if (!tags.includes(tag) || !text?.trim() || !visible(el) || count(tag, text) !== 1)
      return complete('Choose one unique, visible text result')
    receipt = text
    matches = [...values]
      .filter(([key, value]) => text === value && !present.has(tag + '.' + key))
      .map(([key]) => key)
    if (!matches.length) return complete('Expected a new result equal to a submitted parameter')
    for (const [name, value] of values) {
      if (
        inputs.find((i) => i.name === name)?.kind !== 'select' &&
        JSON.stringify({ steps, inputs }).includes(JSON.stringify(value))
      )
        return complete('A field value was also used as a UI label. Use a different example.')
    }
    complete()
  }
  function listen(e: Event) {
    const el = e.target
    if (done || !e.isTrusted || !(el instanceof Element)) return
    try {
      if (e.type === 'click' && e instanceof MouseEvent) {
        if (e.shiftKey) {
          e.preventDefault()
          e.stopImmediatePropagation()
          return selectResult(el)
        }
        const button = el.closest('button')
        if (button) {
          // Enter on a text field may dispatch an implicit submit-button click.
          if (e.detail === 0 && button.type === 'submit' && steps.at(-1)?.action === 'enter') return
          beforeAction()
          steps.push(click(button))
        } else if (el.closest('a,[role="button"],[contenteditable]'))
          throw new Error('Unsupported action')
      } else if (
        e.type === 'keydown' &&
        e instanceof KeyboardEvent &&
        e.key === 'Enter' &&
        !e.isComposing &&
        el instanceof HTMLInputElement
      ) {
        const def = field(el)
        if (!values.has(def.name) || values.get(def.name) !== el.value)
          throw new Error('Expected a demonstrated input')
        beforeAction()
        steps.push({ action: 'enter', name: def.name })
      } else if (
        (e.type === 'input' &&
          (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) ||
        (e.type === 'change' && el instanceof HTMLSelectElement)
      ) {
        remember(el)
      }
      if (steps.length > 32) throw new Error('Too many steps')
    } catch (e) {
      complete(e instanceof Error ? e.message : 'Unsupported action')
    }
  }
  if (record) {
    for (const event of ['click', 'keydown', 'input', 'change'])
      window.addEventListener(event, listen, true)
    setTimeout(() => {
      if (!done) complete('Demonstration timed out')
    }, 120000)
  }
  return {
    field,
    click,
    count,
    receipt: () => receipt,
    read: async () => {
      await result
      if (error) throw new Error(error)
      return { inputs, steps, tag, matches }
    },
  }
}
