// Runs in Playwright's isolated world with site scripting disabled.
type Inspection = { phase: 'start' | 'review' | 'receipt'; values?: Record<string, string> }
export function inspectJourney({ phase, values }: Inspection) {
  const reject = (): never => {
    throw new Error('Unexpected journey page')
  }
  const visible = (node: HTMLElement) => {
    if (
      node.closest('[hidden],[inert],[aria-hidden=true i],noscript') ||
      !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
      !node.offsetHeight ||
      !node.offsetWidth
    )
      return false
    const box = node.getBoundingClientRect()
    const css = getComputedStyle(node)
    return (
      box.right > 0 &&
      box.bottom > 0 &&
      css.fontSize !== '0px' &&
      css.clipPath === 'none' &&
      css.clip === 'auto' &&
      ![css.color, css.webkitTextFillColor].some((s) => /^rgba\(.*?, 0\)$/.test(s))
    )
  }
  function text(node: HTMLElement) {
    if (!visible(node) || node.childElementCount || !node.innerText.trim()) return reject()
    return node.innerText.trim()
  }
  if (
    document.querySelector(
      'script,base,meta[http-equiv],frame,iframe,link,img,svg,object,embed,video,audio,picture,template,style,[style],[contenteditable],textarea,select,[form],[formaction],[formmethod],[formtarget],[formnovalidate],[formenctype],[dirname]',
    ) ||
    [...document.querySelectorAll('*')].some((el) =>
      el.getAttributeNames().some((name) => name.startsWith('on')),
    )
  )
    return reject()

  // Pin static page structure and wording, excluding the dynamic values.
  const clone = document.documentElement.cloneNode(true) as HTMLElement
  for (const input of clone.querySelectorAll('input')) input.removeAttribute('value')
  for (const output of clone.querySelectorAll('output')) output.textContent = ''
  const structure = clone.outerHTML
  if (phase === 'receipt') {
    const output = document.querySelector('output')
    if (
      !output ||
      document.querySelectorAll('output').length !== 1 ||
      document.querySelector('form,button,input')
    )
      return reject()
    const value = text(output)
    if (output.textContent !== value) return reject()
    return {
      kind: 'receipt' as const,
      structure,
      label: output.getAttribute('aria-label') ?? '',
      value,
    }
  }
  const form = document.querySelector('form')
  const button = document.querySelector('button')
  if (
    !form ||
    !button ||
    !visible(form) ||
    document.forms.length !== 1 ||
    document.querySelectorAll('button').length !== 1 ||
    document.querySelector('output') ||
    button.form !== form ||
    button.type !== 'submit' ||
    button.name ||
    button.matches(':disabled') ||
    form.noValidate ||
    (form.target && form.target !== '_self') ||
    (form.acceptCharset && form.acceptCharset.toLowerCase() !== 'utf-8') ||
    form.enctype !== 'application/x-www-form-urlencoded' ||
    form.method !== (phase === 'start' ? 'get' : 'post') ||
    (form.getAttribute('method') ?? 'get').toLowerCase() !== form.method
  )
    return reject()
  const action = new URL(form.action)
  if (
    action.origin !== location.origin ||
    action.href !== location.origin + action.pathname ||
    action.pathname === location.pathname ||
    !form.hasAttribute('action')
  )
    return reject()
  const controls = [...document.querySelectorAll('input')]
  if (controls.length < 1 || controls.length > 8 || form.elements.length !== controls.length + 1)
    return reject()
  const fields = controls.map((input) => {
    if (
      input.form !== form ||
      !visible(input) ||
      input.matches(':disabled') ||
      (input.getAttribute('type') ?? 'text').toLowerCase() !== 'text' ||
      input.type !== 'text' ||
      input.readOnly !== (phase === 'review') ||
      (phase === 'start' && (!input.required || input.defaultValue !== '')) ||
      !input.name ||
      input.hasAttribute('pattern') ||
      input.hasAttribute('list') ||
      !['', 'off'].includes((input.getAttribute('autocomplete') ?? '').toLowerCase()) ||
      !input.labels ||
      input.labels.length !== 1 ||
      input.value !== (values?.[input.name] ?? '')
    )
      return reject()
    const label = input.labels[0]!
    if (!visible(label)) return reject()
    const caption = label.innerText.trim()
    if (
      !caption ||
      (input.hasAttribute('aria-label') && input.getAttribute('aria-label') !== caption)
    )
      return reject()
    return {
      name: input.name,
      caption,
      hint: [input.id, input.placeholder, input.title].join(' '),
      min: Math.max(1, input.minLength),
      max: input.maxLength < 0 ? 256 : Math.min(256, input.maxLength),
    }
  })
  if (values && !form.checkValidity()) return reject()
  return { kind: 'form' as const, structure, action: action.pathname, button: text(button), fields }
}
