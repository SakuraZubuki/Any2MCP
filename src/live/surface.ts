import { isDeepStrictEqual as equal } from 'node:util'
import type { ElementHandle } from 'playwright-core'
import { digest, requireWeb, WebFailure, type Board } from './web-page.js'

export type Control = {
  key: string
  family?: string
  row?: string
  collection?: string
  rowDigest?: string
  label: string
  destination?: string
  kind: 'link' | 'press' | 'text' | 'number' | 'range' | 'select' | 'check' | 'radio'
  disabled: boolean
  value?: string | number | boolean
  options?: string[]
  min?: number
  max?: number
  step?: number
  multiline?: true
  submit?: true
  maxLength?: number
  minLength?: number
  hint?: string
}
export type Surface = {
  path?: string
  heading?: string
  rowTitles?: string[]
  title: string
  text: string
  dialog?: { key: string; title: string; kind: 'native' | 'aria' }
  controls: Control[]
  highlights?: { legend: string; text: string }[]
}

// This function is serialized by Playwright. It receives no model input.
// Retain the exact elements on the browser side until the operation finishes.
function scan(paths: string[]) {
  type Raw = Omit<Control, 'key'>
  const entries: { el: HTMLElement; control: Raw; role: string; indices: number[] }[] = []
  const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/gu, ' ').trim()
  const visible = (el: HTMLElement) =>
    !el.closest('[hidden],[inert],[aria-hidden=true]') &&
    el.getClientRects().length > 0 &&
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    Array.from(el.getClientRects()).some((rect) => rect.width > 0 && rect.height > 0)
  // Native top-layer dialogs implicitly make the rest of the document
  // inert. Custom modal dialogs declare the same boundary via ARIA.
  const modals = Array.from(
    document.querySelectorAll<HTMLElement>(
      'dialog:modal, [role="dialog"][aria-modal="true" i], [role="alertdialog"][aria-modal="true" i]',
    ),
  ).filter((el) => el.matches('dialog:modal') || visible(el))
  if (modals.length > 1 || (modals[0] && !visible(modals[0]))) return null
  const modal = modals[0]
  const scope = modal ?? document.body
  if (!scope) return null
  // Ignore the current state of embedded controls when computing a label.
  const words = (root: Element) => {
    const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    const parts: string[] = []
    for (let n = nodes.nextNode(); n; n = nodes.nextNode()) {
      const p = n.parentElement
      if (
        !p ||
        p.closest(
          'script,style,textarea,select,output,[role=status],[aria-live],[hidden],[aria-hidden=true]',
        )
      )
        continue
      if (!p.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
      parts.push(n.nodeValue ?? '')
    }
    return clean(parts.join(' '))
  }
  const labelled = (el: HTMLElement) => {
    const ids = clean(el.getAttribute('aria-labelledby'))
    if (ids) {
      const parts = ids.split(' ').map((id) => document.getElementById(id))
      if (parts.every((n) => n && n !== el && scope.contains(n)))
        return clean(parts.map((n) => words(n!)).join(' '))
    }
    const explicit = clean(el.getAttribute('aria-label'))
    if (explicit) return explicit
    if (
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement ||
      el instanceof HTMLButtonElement
    ) {
      const labels = clean(
        Array.from(el.labels ?? [])
          .filter((n) => scope.contains(n))
          .map(words)
          .join(' '),
      )
      if (labels) return labels
    }
    if (el instanceof HTMLInputElement && (el.type === 'button' || el.type === 'submit'))
      return clean(el.value)
    if (
      el.matches(
        'a[href],button,summary,[role=button],[role=tab],[role=switch],[role=radio],[role=checkbox]',
      )
    ) {
      const text = words(el)
      if (text) return text
    }
    return clean(el.getAttribute('title')) || clean(el.getAttribute('placeholder'))
  }
  function dialogInfo(el: HTMLElement) {
    const heading = el.querySelector<HTMLElement>('h1,h2,h3,h4,h5,h6,[role=heading]')
    const title = (labelled(el) || (heading && visible(heading) ? words(heading) : '')).slice(
      0,
      160,
    )
    const path: string[] = []
    for (let p: Element | null = el; p && p.parentElement; p = p.parentElement) {
      path.push(p.tagName + '#' + Array.prototype.indexOf.call(p.parentElement.children, p))
    }
    const kind = el.matches('dialog:modal') ? ('native' as const) : ('aria' as const)
    return { title, kind, basis: [kind, el.id, el.getAttribute('role'), path, title] }
  }
  const dialog = modal ? dialogInfo(modal) : undefined
  // Treat an item heading as an address supplied by the user, never as
  // executable code or a CSS selector. Resolve it again on every capture.
  // A missing/duplicate heading cannot turn a row button into a global one.
  const rowSelector = 'tr,[role=row],li,[role=listitem]'
  const scopes = new Map<
    Element,
    Map<Element, { row: string; basis: string; text: string; collection: string }>
  >()
  function rowOf(el: HTMLElement) {
    const item = el.closest(rowSelector)
    if (!item || !scope.contains(item)) return undefined
    const table = item.matches('tr,[role=row]')
    const parent = item.parentElement?.closest(
      table ? 'table,[role=table],[role=grid]' : 'ul,ol,[role=list]',
    )
    if (!parent || !scope.contains(parent) || parent.closest(rowSelector)) return null
    let unique = scopes.get(parent)
    if (!unique) {
      unique = new Map()
      scopes.set(parent, unique)
      const seen = new Map<string, Element>()
      const children = parent.querySelectorAll<HTMLElement>(rowSelector)
      if (children.length > 256) return null
      // Only the collection is structurally bound. Sorting its records must
      // not affect which record is addressed by a given title.
      const path: string[] = []
      for (let p: Element | null = parent; p && p !== document.body; p = p.parentElement) {
        if (path.length >= 20 || !p.parentElement) return null
        path.push(p.tagName + '#' + Array.prototype.indexOf.call(p.parentElement.children, p))
      }
      for (const child of children) {
        if (!visible(child) || child.parentElement?.closest(rowSelector)) continue
        const anchors = Array.from(
          child.querySelectorAll<HTMLElement>(
            table
              ? 'th[scope=row], [role=rowheader], th:not([scope])'
              : 'h1,h2,h3,h4,h5,h6,[role=heading]',
          ),
        ).filter((h) => h.closest(rowSelector) === child && visible(h))
        if (!table && !anchors.length) {
          // A simple list may use one literal text span next to its buttons.
          // Several text fragments or a hidden heading are ambiguous.
          const nodes = Array.from(child.childNodes).filter((n) =>
            n.nodeType === Node.ELEMENT_NODE
              ? !(n as Element).matches('button,input,select,textarea')
              : n.nodeType === Node.TEXT_NODE && clean(n.textContent),
          )
          const node = nodes[0]
          if (
            nodes.length === 1 &&
            node instanceof HTMLSpanElement &&
            !node.childElementCount &&
            !node.hasAttribute('role') &&
            visible(node)
          )
            anchors.push(node)
        }
        if (anchors.length !== 1) continue
        const anchor = anchors[0]!
        if (
          anchor.matches('[contenteditable],[aria-live]') ||
          anchor.querySelector(
            'button,input,textarea,select,[contenteditable],[role=button],[aria-live]',
          )
        )
          continue
        const row = words(anchor).normalize('NFC')
        if (!row || row.length > 120 || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(row)) continue
        const other = seen.get(row)
        if (other) {
          unique.delete(other)
          continue
        }
        seen.set(row, child)
        unique.set(child, {
          row,
          basis: JSON.stringify([path, child.tagName, anchor.tagName, anchor.getAttribute('role')]),
          collection: JSON.stringify(path),
          text: child.innerText.slice(0, 2048),
        })
      }
    }
    return unique.get(item) ?? null
  }
  const overrides = '[formaction],[formtarget],[formmethod],[formenctype],[formnovalidate]'
  const sensitive = (el: Element) => {
    if (
      el.matches(
        'input[type=hidden],input[type=password],input[type=file],input[type=tel],input[type=email],input[type=url],input[type=image]',
      )
    )
      return true
    if (
      /(?:^|\s)(?:current-password|new-password|one-time-code|username|email|tel|cc-[a-z-]+)(?:\s|$)/i.test(
        el.getAttribute('autocomplete') ?? '',
      )
    )
      return true
    const field =
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement
    return /password|passcode|passphrase|credential|secret|token|api[ _-]?key|credit[ _-]?card|密码|口令|验证码|银行卡/i.test(
      [
        el.id,
        el.getAttribute('name'),
        el.getAttribute('aria-label'),
        el.getAttribute('placeholder'),
        field ? labelled(el) : '',
      ]
        .join(' ')
        .normalize('NFKC'),
    )
  }
  // A default local form is eligible for a JS handler. The board's CSP
  // still forbids native submission or navigation, even if discovery fails.
  const localForm = (form: HTMLFormElement) =>
    scope.contains(form) &&
    !form.matches('[action],[target],[enctype],[novalidate]') &&
    ((!form.hasAttribute('method') && form.method === 'get') ||
      (dialog?.kind === 'native' &&
        form.method === 'dialog' &&
        form.closest('dialog') === modal)) &&
    !form.querySelector('a[href],area[href],' + overrides) &&
    Array.from(form.elements).every(
      (field) => scope.contains(field) && !field.matches(overrides) && !sensitive(field),
    )
  const blocked = (el: HTMLElement) => {
    const outbound = 'a,area,[href],[download],[target],[role=link],' + overrides
    if (el.closest(outbound) || el.querySelector(outbound) || sensitive(el)) return true
    if (modal && 'form' in el && el.form instanceof HTMLFormElement && !scope.contains(el.form))
      return true
    if (el instanceof HTMLButtonElement || el instanceof HTMLInputElement) {
      if (el.type === 'reset')
        return !(
          el instanceof HTMLButtonElement &&
          dialog?.kind === 'native' &&
          el.form &&
          el.form.contains(el) &&
          el.form.method === 'dialog' &&
          localForm(el.form)
        )
      if (el.type === 'submit') {
        if (el.form) return !localForm(el.form)
        return !(
          el instanceof HTMLButtonElement &&
          !el.hasAttribute('form') &&
          !el.hasAttribute('type')
        )
      }
    }
    return false
  }
  const bool = (el: HTMLElement, attr: string) => {
    const value = el.getAttribute(attr)
    return value === 'true' ? true : value === 'false' ? false : undefined
  }
  function describe(
    el: HTMLElement,
    role: string,
    indices: number[],
  ): Omit<Raw, 'label' | 'disabled'> | undefined {
    if (el instanceof HTMLAnchorElement) {
      // The server grants a fixed destination, never a model-supplied URL.
      // Do not interpret links embedded in other controls as navigation.
      const href = el.getAttribute('href') ?? ''
      if (
        modal ||
        !paths.length ||
        !/^(?:\/|(?:\.\.?\/)*)?(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.html$/.test(href) ||
        el.origin !== location.origin ||
        el.pathname === location.pathname ||
        !paths.includes(el.pathname) ||
        el.matches(
          '[target],[download],[ping],[rel~=external],[onclick],[contenteditable], [role]:not([role=link])',
        ) ||
        el.closest('button,[role=button],[contenteditable],label,summary') ||
        el.querySelector('button,textarea,input,select,[role=button],[href],[contenteditable]')
      )
        return
      return { kind: 'link', destination: el.pathname }
    }
    if (el instanceof HTMLSelectElement) {
      if (el.multiple || el.options.length > 80) return
      const all = Array.from(el.options)
      const names = all.map((o) => clean(o.label))
      if (
        new Set(names.map((n) => n.normalize('NFC'))).size !== names.length ||
        names.some((n) => n.length > 160)
      )
        return
      all.forEach((o, i) => {
        if (
          names[i] &&
          !o.matches(':disabled') &&
          !o.closest('[hidden],[aria-disabled=true],[aria-hidden=true]') &&
          getComputedStyle(o).display !== 'none'
        )
          indices.push(i)
      })
      const options = indices.map((i) => names[i]!)
      if (!options.length) return
      return { kind: 'select', options, value: names[el.selectedIndex] ?? '' }
    }
    if (el instanceof HTMLInputElement) {
      if (el.type === 'checkbox' || el.type === 'radio') {
        if (el.indeterminate) return
        return { kind: el.type === 'checkbox' ? 'check' : 'radio', value: el.checked }
      }
      if (el.type === 'number' || el.type === 'range') {
        const range = el.type === 'range'
        const bound = (raw: string, fallback?: number) =>
          raw && Number.isFinite(Number(raw)) ? Number(raw) : fallback
        const min = bound(el.min, range ? 0 : undefined),
          max = bound(el.max, range ? 100 : undefined)
        const step = el.step.toLowerCase() === 'any' ? undefined : bound(el.step, 1)
        if (
          (min !== undefined && max !== undefined && min > max) ||
          (step !== undefined && step <= 0)
        )
          return
        const result: Omit<Raw, 'label' | 'disabled'> = {
          kind: el.type,
          value: el.value === '' ? '' : el.valueAsNumber,
        }
        if (min !== undefined) result.min = min
        if (max !== undefined) result.max = max
        if (step !== undefined) result.step = step
        return result
      }
      if (!['text', 'search', 'button', 'submit'].includes(el.type)) return
    }
    if (
      el instanceof HTMLTextAreaElement ||
      (el instanceof HTMLInputElement && ['text', 'search'].includes(el.type))
    ) {
      if (el.value.length > 4096) return
      const result: Omit<Raw, 'label' | 'disabled'> = { kind: 'text', value: el.value }
      if (el instanceof HTMLTextAreaElement) result.multiline = true
      if (el.maxLength >= 0) result.maxLength = el.maxLength
      if (el.minLength >= 0) result.minLength = el.minLength
      return result
    }
    if ((role === 'textbox' || role === 'searchbox') && el.isContentEditable) {
      if (el.innerText.length > 4096) return
      return { kind: 'text', value: el.innerText }
    }
    if (['radio', 'checkbox', 'switch'].includes(role)) {
      const value = bool(el, 'aria-checked')
      if (value === undefined) return
      return { kind: role === 'radio' ? 'radio' : 'check', value }
    }
    if (el.tagName === 'SUMMARY') {
      const p = el.parentElement
      if (!(p instanceof HTMLDetailsElement) || p.querySelector(':scope > summary') !== el) return
      return { kind: 'press', value: p.open }
    }
    if (
      el.matches('button,input[type=button],input[type=submit]') ||
      role === 'button' ||
      role === 'tab'
    ) {
      const value =
        bool(el, 'aria-pressed') ?? bool(el, 'aria-selected') ?? bool(el, 'aria-expanded')
      return value === undefined ? { kind: 'press' } : { kind: 'press', value }
    }
  }
  const candidates = scope.querySelectorAll<HTMLElement>(
    paths.length
      ? 'input,textarea,select,button,summary,[role],a[href]'
      : 'input,textarea,select,button,summary,[role]',
  )
  if (candidates.length > 1024) return null
  for (const el of candidates) {
    if (
      !(el instanceof HTMLElement) ||
      !visible(el) ||
      (!(el instanceof HTMLAnchorElement) && blocked(el))
    )
      continue
    const role = clean(el.getAttribute('role')).toLowerCase()
    const indices: number[] = []
    const data = describe(el, role, indices)
    if (!data) continue
    const label = labelled(el)
    if (!label || label.length > 120 || /[\u0000-\u001f\u007f]/u.test(label)) continue
    const disabled =
      el.matches(':disabled,[disabled],[readonly]') ||
      !!el.closest('[aria-disabled=true],[aria-readonly=true]')
    // Navigation menus commonly use list items. A link addresses a
    // document directly, and duplicate link labels on that page are omitted.
    const identity = data.kind === 'link' ? undefined : rowOf(el)
    if (identity === null) continue
    const control: Raw = {
      label,
      disabled,
      ...data,
      ...(identity
        ? { row: identity.row, collection: identity.collection, rowDigest: identity.text }
        : {}),
    }
    if (
      (el instanceof HTMLButtonElement || el instanceof HTMLInputElement) &&
      el.type === 'submit' &&
      el.form
    ) {
      control.submit = true
      if (el.form.matches(':invalid')) control.disabled = true
    }
    const hint = clean(el.getAttribute('placeholder')) || clean(el.getAttribute('title'))
    if (hint && hint !== label && hint.length <= 120) control.hint = hint
    entries.push({
      el,
      control,
      role: [
        el.tagName,
        role,
        el instanceof HTMLInputElement ? el.type : '',
        ...(identity ? [identity.basis] : []),
      ].join('.'),
      indices,
    })
  }
  // Body text flattens adjacent marks. Keep the visible legend associated
  // with a matching background, omitting ambiguous colors and large pages.
  function highlights() {
    const elements = scope.querySelectorAll<HTMLElement>('div,span,i,b,mark,ins,del')
    if (elements.length > 1024) return []
    const colors = new Map<string, string | null>()
    const marked: { color: string; text: string }[] = []
    for (const el of elements) {
      if (
        !(el instanceof HTMLElement) ||
        el.childElementCount ||
        !el.parentElement ||
        el.closest('button,form,a,input,select,textarea,[role=button],[contenteditable]') ||
        !visible(el)
      )
        continue
      const color = getComputedStyle(el).backgroundColor
      if (!/^rgb\(\d+, \d+, \d+\)$/.test(color)) continue
      const text = el.innerText
      if (text) {
        if (el.tagName !== 'DIV' && text.length <= 160) marked.push({ color, text })
        continue
      }
      const rect = el.getBoundingClientRect()
      const caption = clean(el.parentElement.innerText)
      if (
        rect.width > 42 ||
        rect.height > 42 ||
        !caption ||
        caption.length > 64 ||
        el.parentElement.childElementCount > 2
      )
        continue
      colors.set(color, colors.has(color) && colors.get(color) !== caption ? null : caption)
    }
    return marked
      .flatMap(({ color, text }) => {
        const legend = colors.get(color)
        return legend ? [{ legend, text }] : []
      })
      .slice(0, 24)
  }
  // Chromium includes the list of options of a collapsed select in
  // innerText. They are alternatives, not selected values or row labels.
  // Keep the exact selection in controls and choices in the input schema.
  let text = scope.innerText
  if (modal) {
    const choices = new Set(
      Array.from(modal.querySelectorAll('select option'), (o) => clean(o.textContent)),
    )
    if (choices.size)
      text = text
        .split('\n')
        .filter((line) => !choices.has(clean(line)))
        .join('\n')
  }
  const headings = paths.length
    ? Array.from(scope.querySelectorAll<HTMLElement>('h1,[role=heading][aria-level="1"]')).filter(
        visible,
      )
    : []
  const heading = headings.length === 1 ? words(headings[0]!).slice(0, 240) : undefined
  // Read-only tables on an entry page often supply values for forms on
  // subsequent pages. Keep recognized row names separate from menu text.
  const rowTitles: string[] = []
  if (paths.length) {
    const anchors = scope.querySelectorAll<HTMLElement>('th[scope=row],[role=rowheader]')
    if (anchors.length <= 80)
      for (const anchor of anchors) {
        if (!visible(anchor)) continue
        const identity = rowOf(anchor)
        if (identity) rowTitles.push(identity.row)
      }
  }
  return {
    rowTitles,
    heading,
    highlights: highlights(),
    title: clean(document.title).slice(0, 240),
    text: text.trim().slice(0, 4000),
    dialog,
    entries,
  }
}

function failure(e: unknown, code: string): never {
  if (e instanceof WebFailure) throw e
  throw new WebFailure('LIVE_WEB_' + code)
}

async function capture<T>(
  b: Board,
  work: (
    view: Surface,
    withElement: (key: string) => Promise<ElementHandle<HTMLElement>>,
    indices: (key: string) => number[],
  ) => Promise<T>,
): Promise<T> {
  await b.check()
  const path = b.paths.length ? new URL(b.page.url()).pathname : undefined
  const snapshot = await b.page.evaluateHandle(scan, b.paths)
  try {
    const data = await snapshot.evaluate(
      (s) =>
        s && {
          highlights: s.highlights,
          dialog: s.dialog,
          rowTitles: s.rowTitles,
          heading: s.heading,
          title: s.title,
          text: s.text,
          entries: s.entries.map(({ role, control, indices }) => ({ role, control, indices })),
        },
    )
    requireWeb(data, 'LIMIT')
    const dialog = data.dialog && {
      key: digest(data.dialog.basis),
      title: data.dialog.title,
      kind: data.dialog.kind,
    }
    const labels = new Set<string>(),
      ambiguous = new Set<string>()
    const entries = data.entries
      .map(({ role, control, indices }, index) => {
        const verb = digest([control.kind, control.label.normalize('NFC')])
        const family = path
          ? digest([path, verb, role, dialog?.key, control.destination])
          : digest(dialog ? [verb, role, dialog.key] : [verb, role])
        const name = control.row ? digest([verb, control.row]) : verb
        if (labels.has(name)) ambiguous.add(name)
        labels.add(name)
        const id = control.row
          ? {
              key: digest([family, control.row]),
              family,
              collection: digest(control.collection),
              rowDigest: digest(control.rowDigest),
            }
          : { key: family }
        return { name, index, indices, control: { ...control, ...id } }
      })
      .filter((e) => !ambiguous.has(e.name))
    requireWeb(entries.length <= 80, 'LIMIT')
    const view = {
      ...(path ? { path } : {}),
      ...(data.heading ? { heading: data.heading } : {}),
      ...(data.rowTitles.length && new Set(data.rowTitles).size === data.rowTitles.length
        ? { rowTitles: data.rowTitles }
        : {}),
      ...(dialog ? { dialog } : {}),
      ...(data.highlights.length ? { highlights: data.highlights } : {}),
      title: data.title,
      text: data.text,
      controls: entries.map((e) => e.control),
    }
    const find = (key: string) => {
      const entry = entries.find((e) => e.control.key === key)
      requireWeb(entry, 'CONTROL')
      return entry
    }
    return await work(
      view,
      (key) => snapshot.evaluateHandle((s, i) => s!.entries[i]!.el, find(key).index),
      (key) => find(key).indices,
    )
  } finally {
    await snapshot.dispose()
  }
}

export async function inspectSurface(b: Board): Promise<Surface> {
  try {
    const surface = await capture(b, async (view) => view)
    await b.check()
    return surface
  } catch (e) {
    failure(e, 'SURFACE')
  }
}

function descriptor({ value, disabled, ...control }: Control) {
  return control
}

export async function actOnSurface(
  b: Board,
  c: Control,
  value?: string | number | boolean,
): Promise<void> {
  try {
    await capture(b, async (view, withElement, indices) => {
      const current = view.controls.find((v) => v.key === c.key)
      requireWeb(
        current && !current.disabled && equal(descriptor(c), descriptor(current)),
        'CONTROL',
      )
      const node = await withElement(current.key)
      try {
        requireWeb((await node.isVisible()) && (await node.isEnabled()), 'CONTROL')
        switch (current.kind) {
          case 'link':
            requireWeb(value === undefined && current.destination, 'INPUT')
            await b.follow(node, current.destination)
            break
          case 'press':
          case 'radio':
            requireWeb(value === undefined, 'INPUT')
            if (current.kind === 'press' || !current.value) await node.click()
            break
          case 'check':
            requireWeb(typeof value === 'boolean', 'INPUT')
            if (value !== current.value) await node.click()
            break
          case 'select': {
            requireWeb(typeof value === 'string' && current.options?.includes(value), 'INPUT')
            const index = indices(current.key)[current.options!.indexOf(value)]!
            const option = await node.evaluateHandle(
              (el, i) => (el as HTMLSelectElement).options[i]!,
              index,
            )
            try {
              requireWeb(
                await option.evaluate(
                  (o, v) => o.label.replace(/\s+/gu, ' ').trim() === v && !o.matches(':disabled'),
                  value,
                ),
                'CONTROL',
              )
              await node.selectOption(option)
            } finally {
              await option.dispose()
            }
            break
          }
          case 'number':
          case 'range':
            requireWeb(typeof value === 'number' && Number.isFinite(value), 'INPUT')
            requireWeb(
              await node.evaluate((el, n) => {
                if (!(el instanceof HTMLInputElement)) return false
                const probe = document.createElement('input')
                for (const attr of ['type', 'min', 'max', 'step', 'value'])
                  if (el.hasAttribute(attr)) probe.setAttribute(attr, el.getAttribute(attr)!)
                probe.value = String(n)
                return probe.validity.valid && probe.valueAsNumber === n
              }, value),
              'INPUT',
            )
            await node.fill(String(value))
            await node.evaluate((el) => el.blur())
            break
          case 'text':
            requireWeb(
              typeof value === 'string' &&
                value.length <= Math.min(4096, current.maxLength ?? 4096) &&
                (!value || value.length >= (current.minLength ?? 0)) &&
                !(
                  current.multiline
                    ? /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u
                    : /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u
                ).test(value) &&
                Buffer.from(value).toString() === value,
              'INPUT',
            )
            await node.fill(value)
            await node.evaluate((el) => {
              if (el.isContentEditable) el.dispatchEvent(new Event('change', { bubbles: true }))
              el.blur()
            })
            break
        }
      } finally {
        await node.dispose()
      }
    })
    await b.check()
  } catch (e) {
    failure(e, 'ACTION')
  }
}
