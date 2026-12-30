// All selectors are fixed here. A learned route stores only ordinal positions.
export const selectors = {
  inputs: 'input,select',
  buttons: 'button',
  outputs: 'output,[role="status"],[aria-live="polite"],[aria-live="assertive"],[data-result]',
}

export function inspect(sel: typeof selectors) {
  const visible = (el: HTMLElement, emptyDisplay = false) =>
    !el.closest('[hidden],[inert],[aria-hidden=true i]') &&
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    (emptyDisplay || (!!el.offsetHeight && !!el.offsetWidth)) &&
    getComputedStyle(el).fontSize !== '0px' &&
    !/^rgba\(.*?, 0\)$/.test(getComputedStyle(el).color)
  if (
    document.querySelector(
      'base,meta[http-equiv],script[src],iframe,frame,object,embed,link,textarea,[contenteditable],a[download],img,video,audio',
    )
  )
    throw new Error()
  const inputs = Array.from(
    document.querySelectorAll<HTMLInputElement | HTMLSelectElement>(sel.inputs),
  )
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(sel.buttons))
  const outputs = Array.from(document.querySelectorAll<HTMLElement>(sel.outputs))
  if (
    !inputs.length ||
    inputs.length > 3 ||
    !buttons.length ||
    buttons.length > 4 ||
    !outputs.length ||
    outputs.length > 4
  )
    throw new Error()
  const fields = inputs.map((el) => {
    const text = [
      el.id,
      el.name,
      el.title,
      el.getAttribute('aria-label'),
      el.getAttribute('placeholder'),
      ...Array.from(el.labels ?? [], (l) => l.innerText),
    ].join(' ')
    if (
      !visible(el) ||
      el.matches(':disabled') ||
      el.hasAttribute('list') ||
      !['', 'off'].includes(el.autocomplete) ||
      el.hasAttribute('pattern')
    )
      throw new Error()
    if (el instanceof HTMLSelectElement) {
      if (el.multiple || el.options.length > 64) throw new Error()
      const choices = Array.from(el.options)
        .filter((opt) => !opt.matches(':disabled') && !opt.hidden)
        .map((opt) => opt.value)
      if (
        !choices.length ||
        choices.some((v) => v.length > 256) ||
        choices.length !== new Set(choices).size
      )
        throw new Error()
      return { kind: 'select' as const, text, choices }
    }
    if (!(el instanceof HTMLInputElement) || el.readOnly || !['text', 'number'].includes(el.type))
      throw new Error()
    return {
      kind: el.type === 'number' ? ('number' as const) : ('text' as const),
      text,
      min: el.minLength,
      max: el.maxLength,
    }
  })
  const labels = buttons.map((button) => {
    if (
      !visible(button) ||
      (button.form && button.type !== 'button') ||
      button.type === 'reset' ||
      !button.innerText.trim() ||
      button.innerText.length > 120 ||
      button.matches('[formaction],[formmethod],[formtarget],[popovertarget]')
    )
      throw new Error()
    return button.innerText.trim()
  })
  const displays = outputs.map((output) => {
    if (
      // An empty inline output can have zero width until its first calculation.
      !visible(output, !output.textContent?.trim()) ||
      output.innerText.length > 4096 ||
      output.matches('input,select,button') ||
      output.querySelector('input,select,button') ||
      output.querySelector(sel.outputs)
    )
      throw new Error()
    return output.innerText.trim()
  })
  return { fields, labels, displays }
}

export type Layout = ReturnType<typeof inspect>
