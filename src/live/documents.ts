import { isDeepStrictEqual as equal } from 'node:util'
import { settle } from './explore-action.js'
import { inspectSurface, type Surface } from './surface.js'
import { digest, requireWeb, WebFailure, type Board } from './web-page.js'

export type DocumentPanel = {
  key: string
  active: string
  titles: string[]
  titleKey: string
  bodyKey: string
}

// Serialized in an isolated page. A title is only compared as text. No storage,
// application identifiers, scripts, generated selectors or URLs are consulted.
function scan(editor: { title: string; body: string; search: boolean }) {
  const group =
    'aside,nav,ul,ol,[role=navigation],[role=complementary],[role=list],[role=listbox],[role=tablist]'
  const heading = 'h1,h2,h3,h4,h5,h6,[role=heading]'
  const unsafe =
    'a,area,[href],[download],[target],form,label,summary,details,input,textarea,select,button,[contenteditable],[tabindex],[onclick],[role]:not([role=heading])'
  const visible = (el: HTMLElement) =>
    !el.closest('[inert],[hidden],[aria-hidden=true]') &&
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    el.getClientRects().length > 0
  const clear = (el: HTMLElement) => {
    if (!visible(el)) return false
    const { left, right, top, bottom } = el.getBoundingClientRect()
    if (right <= left || bottom <= top) return false
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
    return !!hit && el.contains(hit)
  }
  const signature = (el: Element) => [el.tagName, el.getAttribute('role')].join(':')
  function path(el: Element) {
    const result: string[] = []
    for (let cur: Element | null = el; cur && cur !== document.body; cur = cur.parentElement) {
      if (result.length >= 20 || !cur.parentElement) return
      result.push(
        signature(cur) + '#' + Array.prototype.indexOf.call(cur.parentElement.children, cur),
      )
    }
    return result
  }
  function marker(el: HTMLElement) {
    const marks: string[] = []
    for (const attr of [
      'aria-current',
      'aria-selected',
      'aria-pressed',
      'data-active',
      'data-selected',
    ]) {
      const value = el.getAttribute(attr)
      if (value === null || value === 'false') continue
      if (value !== 'true' && !(attr === 'aria-current' && value === 'page')) return null
      marks.push(attr)
    }
    for (const cls of el.classList)
      if (/^(?:is-)?(?:current|active|selected)$/.test(cls)) marks.push(cls)
    if (
      marks.length &&
      el.matches(
        '[aria-current=false],[aria-selected=false],[aria-pressed=false],[data-active=false],[data-selected=false]',
      )
    )
      return null
    return marks.sort().join(' ')
  }
  function item(el: HTMLElement) {
    if (
      !el.matches('div,li,article,button,[role=tab],[role=option],[role=listitem],[role=button]') ||
      (el.hasAttribute('role') &&
        !el.matches('[role=tab],[role=button],[role=option],[role=listitem]')) ||
      el.matches(
        'a,[href],[download],[target],[form],[formaction],[formmethod],[formtarget],:disabled,[disabled],[contenteditable],[aria-haspopup],[role=link]',
      ) ||
      el.closest('[aria-disabled=true],form,label,a,summary,[contenteditable]') ||
      el.querySelector(unsafe) ||
      el.querySelectorAll('*').length > 24 ||
      !clear(el) ||
      (!el.matches('button,[role=button],[role=option],[role=tab]') &&
        getComputedStyle(el).cursor !== 'pointer')
    )
      return
    const headings = el.querySelectorAll<HTMLElement>(heading)
    // A compact list can have a plain title and a preview on two separate lines.
    // Accept only two leaf blocks, with the first bound to the editor below.
    let title = headings.length === 1 ? headings[0] : undefined
    if (!headings.length) {
      if (!el.childElementCount) title = el
      else if (
        el.children.length === 2 &&
        Array.from(el.children).every(
          (node) => node instanceof HTMLDivElement && !node.childElementCount,
        ) &&
        !Array.from(el.childNodes).some(
          (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
        )
      )
        title = el.firstElementChild as HTMLElement
    }
    if (
      !title ||
      !clear(title) ||
      title.childElementCount ||
      title.matches('[aria-live]') ||
      (title.scrollWidth > title.clientWidth + 1 && title.clientWidth > 0)
    )
      return
    const name = title.innerText
    if (
      !name ||
      name.length > 120 ||
      name !== name.trim() ||
      name !== title.textContent?.trim() ||
      /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(name) ||
      /[\\/]/u.test(name) ||
      name === '.' ||
      name === '..'
    )
      return
    const selected = marker(el)
    if (selected === null) return
    const shape = Array.from([el, ...el.querySelectorAll('*')], (n) => [
      signature(n),
      n.childElementCount,
      n === title,
    ])
    return { name, selected, shape: JSON.stringify(shape) }
  }
  function inspect() {
    if (document.querySelector('dialog:modal,[aria-modal=true]')) return
    const fields = Array.from(
      document.querySelectorAll<HTMLElement>(
        'input:not([type=hidden]),textarea,[contenteditable=true]',
      ),
    ).filter(visible)
    if (
      fields.length !== (editor.search ? 3 : 2) ||
      fields.some(
        (n) =>
          n.matches(':disabled,[readonly]') ||
          n.closest('[aria-disabled=true],[aria-readonly=true]'),
      )
    )
      return
    const filters = fields.filter(
      (n) =>
        n instanceof HTMLInputElement &&
        (n.type === 'search' ||
          n.matches('[role=searchbox]') ||
          (n.type === 'text' &&
            n.closest('aside,nav,[role=search],[role=complementary],[role=navigation]'))),
    )
    const filter = filters[0]
    if (
      editor.search &&
      (filters.length !== 1 ||
        !(filter instanceof HTMLInputElement) ||
        !clear(filter) ||
        filter.value !== '')
    )
      return
    const input = fields.find(
      (n) => n instanceof HTMLInputElement && (!editor.search || n !== filter),
    )
    const body = fields.find((n) => n instanceof HTMLTextAreaElement)
    if (
      !(input instanceof HTMLInputElement) ||
      input.type !== 'text' ||
      !(body instanceof HTMLTextAreaElement) ||
      !clear(input) ||
      !clear(body) ||
      input.value !== editor.title ||
      body.value !== editor.body
    )
      return
    const lists = Array.from(document.querySelectorAll<HTMLElement>(group))
    if (lists.length > 64) return
    const groups = lists.filter(
      (n) => visible(n) && !n.querySelector(group) && n.childElementCount > 0,
    )
    const root = groups[0]
    if (
      groups.length !== 1 ||
      !root ||
      root.childElementCount > 32 ||
      root.contains(input) ||
      root.contains(body) ||
      root.parentElement?.closest('ul,ol,li,[role=listitem],[role=listbox],[role=tablist]') ||
      root.closest('a,button,[role=link],[role=button],form,[contenteditable]')
    )
      return
    const positions = [path(root), path(input), path(body)]
    if (editor.search && filter) positions.push(path(filter))
    if (positions.some((p) => !p)) return
    const titles: string[] = []
    const elements: HTMLElement[] = []
    const seen = new Set<string>()
    let active = '',
      state = '',
      shape = ''
    for (const el of root.children) {
      if (!(el instanceof HTMLElement)) return
      const record = item(el)
      if (!record || (shape && record.shape !== shape) || seen.has(record.name.normalize('NFC')))
        return
      seen.add(record.name.normalize('NFC'))
      shape = record.shape
      titles.push(record.name)
      elements.push(el)
      if (record.selected) {
        if (active) return
        active = record.name
        state = record.selected
      }
    }
    // A blank input may project to a visible placeholder. Never guess a name
    // from body text, and keep the exact displayed title for the caller.
    if (
      !active ||
      (editor.title
        ? active !== editor.title
        : !/^(?:untitled|\(untitled\)|无标题|未命名)$/iu.test(active))
    )
      return
    return { elements, data: { active, titles, basis: [positions, shape, state] } }
  }
  const found = inspect()
  if (!found) return
  // Retain the actual element, then guard the trusted click in the capture
  // phase. Hover, focus or a pointer handler may have replaced the target.
  const controller = new AbortController()
  let accepted = false
  let stale = false
  const observer = new MutationObserver(() => {
    stale = true
  })
  function arm(index: number) {
    const target = found!.elements[index]
    if (!target) return false
    const valid = () => {
      const now = inspect()
      return (
        now?.elements[index] === target && JSON.stringify(now.data) === JSON.stringify(found!.data)
      )
    }
    if (!valid()) return false
    // Do not read the mutations. A changed label, overlay or editor
    // during the pointer sequence invalidates the original observation.
    observer.observe(document.body, {
      attributes: true,
      childList: true,
      characterData: true,
      subtree: true,
    })
    for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click']) {
      window.addEventListener(
        type,
        (event) => {
          if (
            stale ||
            observer.takeRecords().length > 0 ||
            !event.isTrusted ||
            !(event.target instanceof Node) ||
            !target.contains(event.target) ||
            !valid()
          ) {
            stale = true
            event.preventDefault()
            event.stopImmediatePropagation()
          } else if (type === 'click') accepted = true
        },
        { capture: true, signal: controller.signal },
      )
    }
    return true
  }
  return {
    ...found,
    arm,
    accepted: () => accepted,
    disarm: () => {
      observer.disconnect()
      controller.abort()
    },
  }
}

async function observe(b: Board, view: Surface, intent?: { panel: DocumentPanel; title: string }) {
  await b.check()
  if (b.paths.length || view.path || view.dialog) return
  const fields = view.controls.filter((c) => c.kind === 'text')
  const searches =
    fields.length === 3
      ? fields.filter(
          (c) => !c.multiline && /^(?:(?:search|filter|find)\b|搜索|查找|筛选)/iu.test(c.label),
        )
      : []
  if (searches.length > 1) return
  const search = searches[0]
  const title = fields.find((c) => !c.multiline && c !== search),
    body = fields.find((c) => c.multiline)
  if (
    fields.length !== (search ? 3 : 2) ||
    (search && search.value !== '') ||
    !title ||
    !body ||
    fields.some((c) => c.disabled || c.row || !c.label) ||
    typeof title.value !== 'string' ||
    typeof body.value !== 'string'
  )
    return
  const handle = await b.page.evaluateHandle(scan, {
    title: title.value,
    body: body.value,
    search: !!search,
  })
  try {
    const data = await handle.evaluate((s) => s?.data)
    if (!data || !equal(view, await inspectSurface(b))) return
    const panel: DocumentPanel = {
      key: digest([data.basis, title.key, body.key, search?.key]),
      titleKey: title.key,
      bodyKey: body.key,
      active: data.active,
      titles: data.titles,
    }
    if (!intent) return panel
    const index = panel.titles.indexOf(intent.title)
    requireWeb(
      equal(intent.panel, panel) && index >= 0 && intent.title !== panel.active,
      'DOCUMENT_PANEL',
    )
    const target = await handle.evaluateHandle((s, i) => s!.elements[i]!, index)
    try {
      await target.click({ trial: true, timeout: 700 })
      requireWeb(
        equal(view, await inspectSurface(b)) && (await handle.evaluate((s, i) => s!.arm(i), index)),
        'DOCUMENT_PANEL',
      )
      await target.click({ timeout: 900 })
      await b.check()
      requireWeb(await handle.evaluate((s) => s!.accepted()), 'DOCUMENT_SWITCH')
    } finally {
      await target.dispose()
    }
    return panel
  } finally {
    if (intent) await handle.evaluate((s) => s?.disarm()).catch(() => {})
    await handle.dispose()
  }
}

export async function inspectDocuments(
  b: Board,
  view: Surface,
): Promise<DocumentPanel | undefined> {
  try {
    return await observe(b, view)
  } catch (e) {
    if (e instanceof WebFailure) throw e
    await b.check()
    return undefined
  }
}

export async function selectDocument(
  b: Board,
  before: Surface,
  panel: DocumentPanel,
  title: string,
): Promise<{ after: Surface; panel: DocumentPanel }> {
  try {
    requireWeb(await observe(b, before, { panel, title }), 'DOCUMENT_PANEL')
    const after = await settle(b, (s) =>
      s.controls.some((c) => c.key === panel.titleKey && (c.value === title || c.value === '')),
    )
    const next = await inspectDocuments(b, after)
    requireWeb(
      next &&
        next.key === panel.key &&
        next.active === title &&
        equal([...panel.titles].sort(), [...next.titles].sort()),
      'DOCUMENT_SWITCH',
    )
    return { after, panel: next }
  } catch (e) {
    if (e instanceof WebFailure) throw e
    throw new WebFailure('LIVE_WEB_DOCUMENT_SWITCH')
  }
}
