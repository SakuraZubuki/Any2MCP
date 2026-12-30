type Filter = { caption?: string | null; key: string; headings?: string[]; value?: string }

// Executed entirely in a script-disabled page. The caller receives no rows at
// discovery and at most one exact match at runtime. No cell values in errors.
export function inspectTable(filter: Filter) {
  const text = (value: string) => value.normalize('NFC').replace(/\s+/gu, ' ').trim()
  const unclipped = new WeakMap<HTMLElement, boolean>()
  function withinLayout(e: HTMLElement): boolean {
    const cached = unclipped.get(e)
    if (cached !== undefined) return cached
    const style = getComputedStyle(e)
    const rect = e.getBoundingClientRect()
    const ok =
      style.clipPath === 'none' &&
      style.clip === 'auto' &&
      style.fontSize !== '0px' &&
      !(rect.width > 0 && rect.right <= 0) &&
      !(rect.height > 0 && rect.bottom <= 0) &&
      (!e.parentElement || withinLayout(e.parentElement))
    unclipped.set(e, ok)
    return ok
  }
  const visible = (e: HTMLElement) => {
    if (e.closest('[hidden],[inert],[aria-hidden="true" i]')) return false
    if (!e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false
    const style = getComputedStyle(e)
    if ([style.color, style.webkitTextFillColor].some((color) => /^rgba\(.*?, 0\)$/.test(color)))
      return false
    return withinLayout(e) && e.getClientRects().length > 0
  }
  const simple = (e: HTMLElement) => {
    if (!visible(e) || e.isContentEditable || e.closest('noscript')) return null
    for (const child of e.querySelectorAll('*')) {
      if (
        !(child instanceof HTMLElement) ||
        !/^(A|ABBR|B|BR|CODE|EM|I|MARK|S|SMALL|SPAN|STRONG|SUB|SUP|TIME|U)$/.test(child.tagName) ||
        child.isContentEditable ||
        !visible(child) ||
        (child.innerText.trim() && (!child.offsetWidth || !child.offsetHeight))
      )
        return null
    }
    const value = text(e.innerText)
    if (value && (!e.offsetWidth || !e.offsetHeight)) return null
    return value
  }

  const tables = Array.from(document.querySelectorAll('table')).filter(
    (t) => !t.parentElement?.closest('table') && visible(t),
  )
  const selected =
    filter.caption == null
      ? tables
      : tables.filter((t) => t.caption && simple(t.caption) === filter.caption)
  if (selected.length !== 1) return { error: filter.headings ? 'TABLE_DRIFT' : 'TABLE_SELECTION' }
  const table = selected[0]!
  if (
    table.tBodies.length !== 1 ||
    table.tFoot ||
    table.querySelector('table') ||
    table.querySelectorAll(':scope > caption').length > 1 ||
    table.querySelectorAll(':scope > thead').length > 1 ||
    (table.tHead && table.tHead.rows.length !== 1)
  )
    return { error: 'TABLE_STRUCTURE' }
  const caption = table.caption ? simple(table.caption) : null
  if (table.caption && !caption) return { error: 'TABLE_CAPTION' }
  if (filter.headings && filter.caption !== caption) return { error: 'TABLE_DRIFT' }

  if (table.querySelector('colgroup')) return { error: 'TABLE_STRUCTURE' }
  const header = table.rows[0]
  if (!header || !visible(header) || header.cells.length < 1 || header.cells.length > 16)
    return { error: 'TABLE_HEADER' }
  const headings: string[] = []
  for (const cell of header.cells) {
    if (
      cell.tagName !== 'TH' ||
      cell.colSpan !== 1 ||
      cell.rowSpan !== 1 ||
      (cell.scope && cell.scope !== 'col')
    )
      return { error: 'TABLE_HEADER' }
    const title = simple(cell)
    if (!title || title.length > 120) return { error: 'TABLE_HEADER' }
    headings.push(title)
  }
  if (filter.headings && JSON.stringify(filter.headings) !== JSON.stringify(headings))
    return { error: 'TABLE_DRIFT' }
  const unique = new Set(headings.map((h) => h.normalize('NFKC').toLowerCase()))
  const index = headings.indexOf(filter.key)
  if (unique.size !== headings.length || index === -1) return { error: 'TABLE_HEADER' }
  if (table.rows.length > 1001) return { error: 'TABLE_LIMIT' }

  const seen = new Set<string>()
  let match: string[] | null = null
  for (const row of Array.from(table.rows).slice(1)) {
    if (!visible(row)) continue
    if (row.cells.length !== headings.length) return { error: 'TABLE_ROW_SHAPE' }
    const values: string[] = []
    for (const cell of row.cells) {
      if (cell.tagName !== 'TD' || cell.colSpan !== 1 || cell.rowSpan !== 1)
        return { error: 'TABLE_ROW_SHAPE' }
      const value = simple(cell)
      if (value === null) return { error: 'TABLE_CELL' }
      if (value.length > 4096) return { error: 'TABLE_LIMIT' }
      values.push(value)
    }
    const key = values[index]!
    if (!key || key.length > 256 || /[\p{Cc}\p{Cf}]/u.test(key)) return { error: 'TABLE_KEY' }
    if (seen.has(key)) return { error: 'TABLE_DUPLICATE_KEY' }
    seen.add(key)
    if (filter.value !== undefined && key === filter.value) match = values
  }
  if (!seen.size) return { error: 'TABLE_EMPTY' }
  if (filter.value !== undefined && !match) return { error: 'TABLE_NOT_FOUND' }
  return { caption, headings, match }
}
