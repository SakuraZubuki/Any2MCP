import { isDeepStrictEqual as equal } from 'node:util'
import { settle } from './explore-action.js'
import { inspectSurface, type Surface } from './surface.js'
import { digest, requireWeb, WebFailure, type Board } from './web-page.js'

export type DocumentPanel = {
  key: string
  active: string
  titles: string[]
  offscreen?: string[]
  titleKey: string
  bodyKey: string
}

// Serialized in an isolated page. A title is only compared as text. No storage,
// application identifiers, scripts, generated selectors or URLs are consulted.
function scan(editor: {
  title: string
  body: string
  search: boolean
  query: string
  active?: string
}) {
  const group =
    'aside,nav,ul,ol,[role=navigation],[role=complementary],[role=list],[role=listbox],[role=tablist]'
  const heading = 'h1,h2,h3,h4,h5,h6,[role=heading]'
  const unsafe =
    'a,area,[href],[download],[target],form,label,summary,details,input,textarea,select,button,[contenteditable],[tabindex],[onclick],[role]:not([role=heading])'
  const visible = (el: HTMLElement) =>
    !el.closest('[inert],[hidden],[aria-hidden=true]') &&
    el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
    el.getClientRects().length > 0
  // Only one vertical movement can reveal the list: either its own
  // scrollport or the document's. A declared overflow:auto alone proves
  // nothing, since a flex/grid child may expand to its entire content.
  const page = document.scrollingElement
  const vw = document.documentElement.clientWidth
  const vh = document.documentElement.clientHeight
  const pageScroll =
    page instanceof HTMLElement &&
    page.scrollHeight > vh + 1 &&
    ![document.body, document.documentElement].some((n) =>
      /hidden|clip/.test(getComputedStyle(n).overflowY),
    )
      ? page
      : undefined
  const bounds = (el: HTMLElement) => {
    const r = el.getBoundingClientRect()
    const top = r.top + el.clientTop,
      left = r.left + el.clientLeft
    return { top, left, bottom: top + el.clientHeight, right: left + el.clientWidth }
  }
  function port(list: HTMLElement) {
    for (let p: HTMLElement | null = list; p && p !== document.body; p = p.parentElement) {
      const css = getComputedStyle(p)
      if (p.scrollHeight <= p.clientHeight + 1 || !['auto', 'scroll'].includes(css.overflowY))
        continue
      if (
        p !== list &&
        (!p.matches('aside,nav,[role=complementary],[role=navigation]') ||
          p.childElementCount !== 1)
      )
        return null
      const rect = bounds(p)
      if (
        rect.top < 0 ||
        rect.bottom > vh ||
        !p.clientHeight ||
        p.scrollWidth > p.clientWidth + 1 ||
        p.scrollLeft !== 0
      )
        return null
      return p
    }
    return pageScroll
  }
  // The return value is a vertical displacement. Zero means directly
  // hittable; undefined means hidden, covered, or unreachable. Reading
  // layout never changes the viewport or fires a scroll event.
  function reach(el: HTMLElement, owner?: HTMLElement, field = false) {
    if (!visible(el)) return
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2 || r.left < 0 || r.right > vw) return
    const clip = owner && owner !== page ? bounds(owner) : { top: 0, bottom: vh }
    if (!field && r.height > clip.bottom - clip.top) return
    for (let p: HTMLElement | null = el; p && p !== document.body; p = p.parentElement) {
      const css = getComputedStyle(p)
      if (
        css.clipPath !== 'none' ||
        css.maskImage !== 'none' ||
        css.pointerEvents === 'none' ||
        css.contentVisibility !== 'visible' ||
        css.transform !== 'none' ||
        css.translate !== 'none' ||
        css.position === 'fixed' ||
        css.position === 'sticky'
      )
        return
      if (p === el) continue
      const box = bounds(p)
      if (css.overflowX !== 'visible' && (r.left < box.left - 1 || r.right > box.right + 1)) return
      if (
        p !== owner &&
        css.overflowY !== 'visible' &&
        (owner && owner !== page && p.contains(owner)
          ? clip.top < box.top - 1 || clip.bottom > box.bottom + 1
          : r.top < box.top - 1 || r.bottom > box.bottom + 1)
      )
        return
    }
    const top = Math.max(clip.top, r.top),
      bottom = Math.min(clip.bottom, r.bottom)
    if (bottom - top >= 1) {
      const hit = document.elementFromPoint((r.left + r.right) / 2, (top + bottom) / 2)
      if (!hit || !el.contains(hit)) return
    }
    if (r.top >= clip.top && r.bottom <= clip.bottom) return 0
    if (
      !owner ||
      r.top + owner.scrollTop < clip.top - 1 ||
      r.bottom + owner.scrollTop > clip.top + owner.scrollHeight + 1
    )
      return
    return (r.top + r.bottom - clip.top - clip.bottom) / 2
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
      !visible(el) ||
      el.matches('[aria-busy=true]') ||
      ['absolute', 'fixed', 'sticky'].includes(getComputedStyle(el).position) ||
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
      !visible(title) ||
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
    return { name, selected, title, shape: JSON.stringify(shape) }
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
        reach(filter, pageScroll, true) === undefined ||
        filter.value !== editor.query)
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
      reach(input, pageScroll, true) === undefined ||
      reach(body, pageScroll, true) === undefined ||
      input.value !== editor.title ||
      body.value !== editor.body
    )
      return
    const lists = Array.from(document.querySelectorAll<HTMLElement>(group))
    if (lists.length > 64) return
    const groups = lists.filter(
      (n) =>
        visible(n) &&
        !n.querySelector(group) &&
        (n.childElementCount > 0 || (editor.query && !n.textContent?.trim())),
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
    const owner = port(root)
    if (
      owner === null ||
      root.closest('[aria-busy=true],[aria-rowcount],[aria-setsize]') ||
      root.querySelector('[aria-setsize],[aria-posinset]')
    )
      return
    const offsets: number[] = []
    // Large stretches of empty scroll range can represent unmounted
    // pages. Require a contiguous stack of actual, normal-flow rows.
    const origin = bounds(root).top - root.scrollTop
    const gap = 96
    let lastBottom = origin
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
      const offset = reach(el, owner)
      const labelOffset = reach(record.title, owner)
      if (offset === undefined || labelOffset === undefined) return
      const rect = el.getBoundingClientRect(),
        caption = record.title.getBoundingClientRect()
      if (
        caption.top < rect.top - 1 ||
        caption.bottom > rect.bottom + 1 ||
        (owner && (rect.top < lastBottom - 1 || rect.top > lastBottom + gap))
      )
        return
      lastBottom = rect.bottom
      offsets.push(offset || labelOffset)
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
    if (owner === root && origin + root.scrollHeight - lastBottom > gap) return
    // While filtering, the active record may be absent, never replaced by
    // another selected record. For an empty result the outer structure
    // and both editor fields are still required.
    const expected = editor.active ?? active
    if (
      !expected ||
      active !== (titles.includes(expected) ? expected : '') ||
      (editor.title
        ? expected !== editor.title
        : !/^(?:untitled|\(untitled\)|无标题|未命名)$/iu.test(expected))
    )
      return
    return { elements, owner, offsets, data: { active, titles, positions, shape, state } }
  }
  const found = inspect()
  if (!found) return
  const controller = new AbortController()
  let accepted = false,
    stale = false
  const observer = new MutationObserver(() => {
    stale = true
  })
  function valid(index: number, requireHit = true) {
    if (stale || observer.takeRecords().length) return false
    const now = inspect()
    return (
      !!now &&
      now.owner === found!.owner &&
      (!requireHit || now.offsets[index] === 0) &&
      now.elements.every((n, i) => n === found!.elements[i]) &&
      JSON.stringify(now.data) === JSON.stringify(found!.data)
    )
  }
  // Begin observing before the first scroll, not after the trial click.
  // Even an identical-looking replacement must not receive the press.
  function prepare(index: number) {
    if (!valid(index, false)) return false
    observer.observe(document.body, {
      attributes: true,
      childList: true,
      characterData: true,
      subtree: true,
    })
    const offset = found!.offsets[index]
    if (offset) found!.owner!.scrollBy({ top: offset, behavior: 'instant' })
    return true
  }
  function arm(index: number) {
    const target = found!.elements[index]
    if (!target || !valid(index)) return false
    for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click']) {
      window.addEventListener(
        type,
        (event) => {
          if (
            stale ||
            !event.isTrusted ||
            !(event.target instanceof Node) ||
            !target.contains(event.target) ||
            !valid(index)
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
    prepare,
    valid,
    arm,
    accepted: () => accepted,
    disarm: () => {
      observer.disconnect()
      controller.abort()
    },
  }
}

// Keep a single structural witness per board. A filtered or empty list
// cannot itself prove the shape of missing records or an absent marker.
const witnesses = new WeakMap<Board, { panel: DocumentPanel; shape: string; state: string }>()
const identity = ({ offscreen, ...rest }: DocumentPanel) => rest
type Selection = { panel: DocumentPanel; title: string }
type Filter = { panel: DocumentPanel; query: string }
async function observe(b: Board, view: Surface, options?: Selection | Filter) {
  const intent = options && 'title' in options ? options : undefined
  const filter = options && 'query' in options ? options : undefined
  const query = filter?.query ?? ''
  const prior = filter ? witnesses.get(b) : undefined
  if (filter && (!prior || !query.trim() || !equal(identity(filter.panel), identity(prior.panel))))
    return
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
    (filter && !search) ||
    (search && search.value !== query) ||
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
    query,
    active: filter?.panel.active,
  })
  try {
    const data = await handle.evaluate(
      (s) => s && { ...s.data, offscreen: s.data.titles.filter((_, i) => s.offsets[i] !== 0) },
    )
    if (!data || !equal(view, await inspectSurface(b))) return
    const shape = data.shape || prior?.shape,
      state = data.state || prior?.state
    if (!shape || !state) return
    const basis = [data.positions, shape, state]
    const panel: DocumentPanel = {
      key: digest([basis, title.key, body.key, search?.key]),
      titleKey: title.key,
      bodyKey: body.key,
      active: data.active,
      titles: data.titles,
      ...(data.offscreen.length ? { offscreen: data.offscreen } : {}),
    }
    if (prior) {
      if (
        panel.key !== prior.panel.key ||
        !panel.titles.every((t) => prior.panel.titles.includes(t))
      )
        return
      return panel
    }
    if (!intent) {
      witnesses.set(b, { panel: structuredClone(panel), shape, state })
      return panel
    }
    const index = panel.titles.indexOf(intent.title)
    requireWeb(
      equal(identity(intent.panel), identity(panel)) && index >= 0 && intent.title !== panel.active,
      'DOCUMENT_PANEL',
    )
    const target = await handle.evaluateHandle((s, i) => s!.elements[i]!, index)
    try {
      requireWeb(await handle.evaluate((s, i) => s!.prepare(i), index), 'DOCUMENT_PANEL')
      if (panel.offscreen?.includes(intent.title)) await b.page.waitForTimeout(100)
      requireWeb(
        equal(view, await inspectSurface(b)) &&
          (await handle.evaluate((s, i) => s!.valid(i), index)),
        'DOCUMENT_PANEL',
      )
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

export async function inspectMatches(
  b: Board,
  view: Surface,
  panel: DocumentPanel,
  query: string,
): Promise<string[] | undefined> {
  try {
    const result = await observe(b, view, { panel, query })
    return result?.titles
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
