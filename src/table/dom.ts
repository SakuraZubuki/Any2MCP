type Filter = {
  caption?: string | null
  key?: string
  headings?: string[]
  value?: string
  project?: number[]
  training?: { key: string; output: string[] }[]
  relations?: 'survey' | { index: number; cells: number; characters: number }
}

// Ordinary discovery receives no rows. Only the internal relation builder can
// request an in-memory view, after screening the visible labels in a survey.
// Normal lookup always returns at most one match. No cell values in errors.
export function inspectTable(filter: Filter) {
  if (filter.training && (filter.training.length < 2 || filter.training.length > 11))
    return { error: 'TABLE_EXAMPLES' }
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
      (style.overflowX === 'visible' || !!rect.width) &&
      (style.overflowY === 'visible' || !!rect.height) &&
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
    (t) => !t.parentElement?.closest('table') && !t.closest('noscript') && visible(t),
  )
  const view = filter.relations
  if (view === 'survey') {
    if (tables.length > 12) return { error: 'TABLE_LIMIT' }
    const descriptors = []
    for (const [index, table] of tables.entries()) {
      const header = table.rows[0]
      if (table.rows.length > 1001 || (header && header.cells.length > 16))
        return { error: 'TABLE_LIMIT' }
      if (!header || !visible(header) || header.cells.length < 2) continue
      const caption = table.caption ? simple(table.caption) : null
      if ((table.caption && !caption) || (!caption && tables.length > 1)) continue
      // Even a malformed neighbour can make this caption ambiguous to the
      // projection reader, which also checks the visible inventory on replay.
      if (
        caption &&
        tables.some(
          (other) =>
            table !== other &&
            other.caption &&
            visible(other.caption) &&
            text(other.caption.innerText) === caption,
        )
      )
        continue
      const headings = Array.from(header.cells, (cell) =>
        cell.tagName === 'TH' ? simple(cell) : null,
      )
      if (headings.some((h) => !h)) continue
      descriptors.push({ index, caption, headings: headings as string[] })
    }
    return { caption: null, headings: [], match: null, descriptors }
  }
  const selected =
    filter.caption == null
      ? tables
      : tables.filter((t) => t.caption && simple(t.caption) === filter.caption)
  if (view && selected.length > 1) return { error: 'TABLE_SELECTION' }
  if (selected.length !== 1) return { error: filter.headings ? 'TABLE_DRIFT' : 'TABLE_SELECTION' }
  const table = selected[0]!
  if (view && (!filter.headings || tables[view.index] !== table || filter.training))
    return { error: 'TABLE_DRIFT' }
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
  const index = filter.key === undefined ? -1 : headings.indexOf(filter.key)
  if (unique.size !== headings.length || (!filter.training && !view && index === -1))
    return { error: 'TABLE_HEADER' }
  if (table.rows.length > 1001) return { error: 'TABLE_LIMIT' }

  const seen = new Set<string>()
  // In training mode scan every possible key once. Only the coordinates of
  // matching columns leave this script-disabled page, never candidate rows.
  const training = filter.training
  const trials = training
    ? headings.map(() => ({
        seen: new Set<string>(),
        valid: true,
        rows: new Map<string, string[]>(),
      }))
    : []
  let match: string[] | null = null
  const rows: string[][] = []
  let characters = 0
  for (const row of Array.from(table.rows).slice(1)) {
    if (!visible(row)) continue
    if (view && (row.cells.length > 16 || (rows.length + 1) * headings.length > view.cells))
      return { error: 'TABLE_LIMIT' }
    if (row.cells.length !== headings.length) return { error: 'TABLE_ROW_SHAPE' }
    const values: string[] = []
    for (const cell of row.cells) {
      if (cell.tagName !== 'TD' || cell.colSpan !== 1 || cell.rowSpan !== 1)
        return { error: 'TABLE_ROW_SHAPE' }
      const value = simple(cell)
      if (value === null) return { error: 'TABLE_CELL' }
      if (value.length > 4096) return { error: 'TABLE_LIMIT' }
      if (view && (characters += value.length) > view.characters) return { error: 'TABLE_LIMIT' }
      values.push(value)
    }
    if (view) {
      rows.push(values)
      continue
    }
    if (training) {
      for (const [i, trial] of trials.entries()) {
        if (!trial.valid) continue
        const value = values[i]!
        if (
          !value ||
          value.length > 256 ||
          /[\p{Cc}\p{Cf}]/u.test(value) ||
          trial.seen.has(value)
        ) {
          trial.valid = false
          continue
        }
        trial.seen.add(value)
        if (training.some((s) => s.key === value)) trial.rows.set(value, values)
      }
      continue
    }
    const key = values[index]!
    if (!key || key.length > 256 || /[\p{Cc}\p{Cf}]/u.test(key)) return { error: 'TABLE_KEY' }
    if (seen.has(key)) return { error: 'TABLE_DUPLICATE_KEY' }
    seen.add(key)
    if (filter.value !== undefined && key === filter.value)
      match = filter.project ? filter.project.map((i) => values[i]!) : values
  }
  if (view) return { caption, headings, match: null, rows, characters }
  if (training) {
    const candidates: { key: number; choices: number[][] }[] = []
    for (const [key, trial] of trials.entries()) {
      if (!trial.valid || trial.rows.size !== training.length) continue
      const choices = training[0]!.output.map((_, out) =>
        headings.flatMap((_, i) =>
          key !== i && training.every((s) => trial.rows.get(s.key)![i] === s.output[out])
            ? [i]
            : [],
        ),
      )
      if (choices.every((c) => c.length)) candidates.push({ key, choices })
    }
    return { caption, headings, match: null, candidates }
  }
  if (!seen.size) return { error: 'TABLE_EMPTY' }
  if (filter.value !== undefined && !match) return { error: 'TABLE_NOT_FOUND' }
  return { caption, headings, match }
}
