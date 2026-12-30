import { z } from 'zod'

export const cardLayout = z.strictObject({
  container: z.enum(['body', 'main', 'section', 'div']),
  grouping: z.enum(['flat', 'wrapped']),
})
export type CardLayout = z.infer<typeof cardLayout>
type Query = {
  caption: string | null
  cards: CardLayout
  headings: string[]
  key: string
  value: string
}
export type CardGroup =
  | { error: string }
  | {
      caption: string | null
      cards: CardLayout
      headings: string[]
      rows: number
      unique: string[]
      match: string[] | null
    }

// Self-contained Playwright probe. On discovery no data values cross out of
// the page. On lookup, validate every visible sibling before returning a match.
export function inspectCards(query: Query | null): CardGroup[] {
  const text = (el: HTMLElement) => el.innerText.normalize('NFC').replace(/\s+/gu, ' ').trim()
  const visible = (el: HTMLElement) => {
    if (
      el.closest('[hidden],[inert],[aria-hidden="true" i],noscript') ||
      !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
      !el.getClientRects().length
    )
      return false
    const css = getComputedStyle(el)
    if ([css.color, css.webkitTextFillColor].some((c) => /^rgba\(.*?, 0\)$/.test(c))) return false
    for (let p: HTMLElement | null = el; p; p = p.parentElement) {
      const style = getComputedStyle(p)
      const box = p.getBoundingClientRect()
      if (
        (style.overflowX !== 'visible' && !box.width) ||
        (style.overflowY !== 'visible' && !box.height) ||
        style.clip !== 'auto' ||
        style.clipPath !== 'none' ||
        style.fontSize === '0px' ||
        (box.width > 0 && box.right <= 0) ||
        (box.height > 0 && box.bottom <= 0)
      )
        return false
    }
    return true
  }
  function label(el: HTMLElement) {
    if (!visible(el) || el.isContentEditable) return null
    for (const child of el.querySelectorAll('*')) {
      if (
        !(child instanceof HTMLElement) ||
        !/^(A|ABBR|B|BR|CODE|DFN|EM|I|MARK|S|SMALL|SPAN|STRONG|SUB|SUP|TIME|U)$/.test(
          child.tagName,
        ) ||
        !visible(child) ||
        child.isContentEditable ||
        (text(child) && (!child.offsetHeight || !child.offsetWidth))
      )
        return null
    }
    const value = text(el)
    return value && (!el.offsetWidth || !el.offsetHeight) ? null : value
  }
  const strayText = (element: Element) =>
    Array.from(element.childNodes).some(
      (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
    )
  const parents = new Set<HTMLElement>()
  for (const article of document.querySelectorAll('article')) {
    const parent = article.parentElement
    if (
      !parent ||
      !/^(BODY|MAIN|SECTION|DIV)$/.test(parent.tagName) ||
      parent.closest('article,table,form') ||
      !visible(article) ||
      !article.querySelector(':scope > dl')
    )
      continue
    parents.add(parent)
    if (parents.size > 12) return [{ error: 'CARD_GROUP_LIMIT' }]
  }
  const groups = Array.from(parents, (parent) => {
    const headers = parent.querySelectorAll<HTMLElement>(':scope > :is(h1,h2,h3,h4,h5,h6)')
    const caption = headers.length === 1 ? label(headers[0]!) : null
    return { parent, caption, invalid: headers.length > 1 || (headers.length === 1 && !caption) }
  })
  function read({ parent, caption, invalid }: (typeof groups)[number]): CardGroup {
    if (
      invalid ||
      (caption && caption.length > 120) ||
      (!caption && groups.length !== 1) ||
      groups.some((group) => group.parent !== parent && caption === group.caption)
    )
      return { error: 'CARD_SELECTION' }
    const all = parent.querySelectorAll<HTMLElement>(':scope > article')
    if (all.length > 1000) return { error: 'CARD_LIMIT' }
    const articles = Array.from(all).filter(visible)
    if (articles.length < 2) return { error: 'SITE_TOO_FEW_ROWS' }
    const container = parent.tagName.toLowerCase() as CardLayout['container']
    let grouping: CardLayout['grouping'] | undefined
    let headings: string[] | undefined
    const values = new Map<string, Set<string>>()
    let match: string[] | null = null
    for (const article of articles) {
      const lists = article.querySelectorAll('dl')
      const list = lists[0]
      if (
        !list ||
        lists.length !== 1 ||
        list.parentElement !== article ||
        !visible(list) ||
        strayText(list) ||
        article.querySelector('article,table,form,input,button,textarea,select,[contenteditable]')
      )
        return { error: 'CARD_STRUCTURE' }
      const wrapped = list.firstElementChild?.tagName === 'DIV'
      const mode = wrapped ? 'wrapped' : 'flat'
      if (grouping && grouping !== mode) return { error: 'CARD_STRUCTURE' }
      grouping = mode
      const children = Array.from(list.children)
      if (
        wrapped &&
        children.some(
          (el) =>
            !(el instanceof HTMLDivElement) ||
            !visible(el) ||
            el.children.length !== 2 ||
            strayText(el),
        )
      )
        return { error: 'CARD_STRUCTURE' }
      const pairs = wrapped ? children.flatMap((el) => Array.from(el.children)) : children
      if (pairs.length < 4 || pairs.length > 32 || pairs.length % 2 !== 0)
        return { error: 'CARD_STRUCTURE' }
      const names: string[] = []
      const row: string[] = []
      for (let i = 0; i < pairs.length; i += 2) {
        const term = pairs[i]!,
          definition = pairs[i + 1]!
        if (
          !(term instanceof HTMLElement) ||
          term.tagName !== 'DT' ||
          !(definition instanceof HTMLElement) ||
          definition.tagName !== 'DD'
        )
          return { error: 'CARD_STRUCTURE' }
        const name = label(term)
        const value = label(definition)
        if (!name || name.length > 120 || /[\p{Cc}\p{Cf}]/u.test(name))
          return { error: 'CARD_HEADER' }
        if (value === null || value.length > 4096) return { error: 'CARD_VALUE' }
        names.push(name)
        row.push(value)
      }
      if (new Set(names.map((name) => name.normalize('NFKC').toLowerCase())).size !== names.length)
        return { error: 'CARD_HEADER' }
      if (!headings) {
        headings = names
        for (const name of names) values.set(name, new Set())
        if (
          query &&
          (query.cards.container !== container ||
            query.cards.grouping !== grouping ||
            JSON.stringify(names) !== JSON.stringify(query.headings))
        )
          return { error: 'CARD_DRIFT' }
      } else if (JSON.stringify(names) !== JSON.stringify(headings)) return { error: 'CARD_DRIFT' }
      for (const [i, name] of names.entries()) {
        const value = row[i]!
        const seen = values.get(name)
        if (!seen) continue
        if (!value || value.length > 256 || /[\p{Cc}\p{Cf}]/u.test(value) || seen.has(value)) {
          if (name === query?.key)
            return { error: seen.has(value) ? 'CARD_DUPLICATE_KEY' : 'CARD_KEY' }
          values.delete(name)
        } else seen.add(value)
        if (name === query?.key && value === query.value) match = row
      }
    }
    return {
      caption,
      cards: { container, grouping: grouping! },
      headings: headings!,
      rows: articles.length,
      unique: [...values.keys()],
      match,
    }
  }
  return groups.filter((group) => !query || group.caption === query.caption).map(read)
}
