import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual as equal } from 'node:util'
import type { Page } from 'playwright-core'
import { board, digest, requireWeb, WebFailure, type Board } from './web-page.js'

export type Item = { text: string; completed: boolean }
export const views = ['all', 'active', 'completed'] as const
export type View = (typeof views)[number]
type Profile = {
  domDigest: string
  add: string
  rowShape: string
  prepend: boolean
  filters?: Record<View, string>
}

function box(page: Page) {
  return page.getByRole('textbox').or(page.getByRole('searchbox'))
}
function switches(page: Page) {
  return page.getByRole('checkbox')
}
function actions(page: Page) {
  return page.getByRole('button').or(page.getByRole('link')).or(page.getByRole('tab'))
}

// Labels distinguish controls only by digest. Their meanings come from
// comparing observed rows, never from translated button names or CSS classes.
async function controls(page: Page) {
  const raw = await actions(page).evaluateAll((elements) => {
    if (elements.length > 256) return null
    const valid = elements.filter((el) => {
      const item = el.closest('li,[role=listitem],tr,[role=row],article')
      if (
        item?.querySelector('input[type=checkbox],[role=checkbox]') ||
        el.matches('[download],[target]')
      )
        return false
      if (el.matches('a,[href]'))
        return /^#[A-Za-z0-9_/-]{0,64}$/.test(el.getAttribute('href') ?? '')
      return el.matches('button,[role=button],[role=tab]')
    })
    return valid.map((el) => {
      let grouped = false
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (p.querySelector('input,textarea,select')) break
        const group = valid.filter((control) => p!.contains(control))
        if (group.length === 3) {
          grouped = true
          break
        }
        if (group.length > 3) break
      }
      const description = [
        el.tagName,
        el.getAttribute('role'),
        el.getAttribute('type'),
        el.getAttribute('href'),
        el.getAttribute('aria-label'),
        el.getAttribute('title'),
        (el as HTMLElement).innerText?.trim(),
      ]
      return {
        index: elements.indexOf(el),
        description,
        grouped,
        button: el.matches('button,[role=button]'),
      }
    })
  })
  requireWeb(raw && raw.length <= 12)
  return raw.map(({ description, ...rest }) => ({ ...rest, key: digest(description) }))
}

async function click(b: Board, key: string) {
  const options = (await controls(b.page)).filter((c) => c.key === key)
  requireWeb(options.length === 1, 'CONTROL')
  await b.check()
  await actions(b.page).nth(options[0]!.index).click()
}

async function rows(b: Board) {
  await b.check()
  const found = await switches(b.page).evaluateAll((elements) => {
    if (elements.length > 101) return null
    const items = []
    for (const [index, checkbox] of elements.entries()) {
      const row = checkbox.closest('li,[role=listitem],tr,[role=row],article')
      if (!row) continue
      if (row.querySelectorAll('input[type=checkbox],[role=checkbox]').length !== 1) return null
      const native = checkbox instanceof HTMLInputElement && checkbox.type === 'checkbox'
      if (!native && !['true', 'false'].includes(checkbox.getAttribute('aria-checked') ?? ''))
        return null
      const completed = native ? checkbox.checked : checkbox.getAttribute('aria-checked') === 'true'
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT)
      const labels = []
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const parent = text.parentElement
        const value = text.nodeValue?.trim()
        if (
          !value ||
          !parent ||
          parent.closest('button,a,[role=button],script,style,[hidden],[aria-hidden=true]')
        )
          continue
        const range = new Range()
        range.selectNodeContents(text)
        if (!range.getClientRects().length || getComputedStyle(parent).visibility !== 'visible')
          continue
        labels.push({ value, tag: parent.tagName })
      }
      if (labels.length !== 1 || labels[0]!.value.length > 160) return null
      const shape = [
        row.tagName,
        row.getAttribute('role'),
        checkbox.tagName,
        checkbox.getAttribute('role'),
        labels[0]!.tag,
      ]
      items.push({ index, shape, item: { text: labels[0]!.value, completed } })
    }
    return items
  })
  requireWeb(found && found.length <= 100)
  return found.map(({ index, item, shape }) => ({ index, item, shape: digest(shape) }))
}

export async function observe(
  b: Board,
  shape: string | undefined,
  expected?: (items: Item[]) => boolean,
) {
  const end = Date.now() + 1000
  let previous: Item[] | undefined
  while (Date.now() < end) {
    const data = await rows(b)
    requireWeb(
      data.every((r) => r.shape === (shape ?? data[0]?.shape)),
      'ROW',
    )
    const items = data.map((r) => r.item)
    if (equal(previous, items) && (!expected || expected(items)))
      return { items, shape: data[0]?.shape }
    previous = items
    await b.page.waitForTimeout(35)
  }
  throw new WebFailure('LIVE_WEB_UNVERIFIED')
}

export async function initial(b: Board) {
  const input = box(b.page)
  await input.first().waitFor({ state: 'visible' })
  requireWeb((await input.count()) === 1)
  const shape = await input.evaluate((el) => {
    if (
      !(el instanceof HTMLInputElement) ||
      !['text', 'search'].includes(el.type) ||
      el.value ||
      el.disabled ||
      el.readOnly
    )
      return null
    return [
      el.tagName,
      el.type,
      el.required,
      el.minLength,
      el.maxLength,
      el.placeholder,
      el.getAttribute('aria-label'),
      Array.from(el.labels ?? [], (l) => l.innerText),
    ]
  })
  requireWeb(shape)
  requireWeb(!(await observe(b, undefined)).items.length, 'NOT_EMPTY')
  const list = await controls(b.page)
  return {
    domDigest: digest([shape, list]),
    buttons: list.filter((c) => c.button && !c.grouped).map((c) => c.key),
  }
}

export async function insert(b: Board, action: string, text: string) {
  await b.check()
  const input = box(b.page)
  requireWeb((await input.count()) === 1)
  await input.fill(text)
  requireWeb(
    (await input.inputValue()) === text &&
      (await input.evaluate((el) => el instanceof HTMLInputElement && el.validity.valid)),
    'TEXT',
  )
  if (action === 'enter') await input.press('Enter')
  else await click(b, action)
}

export async function toggle(b: Board, shape: string, text: string) {
  const targets = (await rows(b)).filter((r) => r.item.text === text && r.shape === shape)
  requireWeb(targets.length === 1, 'ROW')
  await switches(b.page).nth(targets[0]!.index).click()
}

export function filtered(all: Item[], view: View) {
  return all.filter((row) => view === 'all' || row.completed === (view === 'completed'))
}
export async function select(b: Board, profile: Profile, view: View) {
  requireWeb(profile.filters, 'FILTER')
  await click(b, profile.filters[view])
}

async function filters(b: Board, shape: string, all: Item[]) {
  const group = (await controls(b.page)).filter((c) => c.grouped)
  if (!group.length) return
  requireWeb(group.length === 3, 'FILTER')
  const map: Partial<Record<View, string>> = {}
  for (const { key } of group) {
    await click(b, key)
    await b.page.waitForTimeout(70)
    const { items } = await observe(b, shape)
    const mode = views.find((v) => equal(items, filtered(all, v)))
    requireWeb(mode && !map[mode], 'FILTER')
    map[mode] = key
  }
  // Exercise every transition from a different view. A destructive action
  // cannot pass by producing the expected subset just once.
  for (const view of ['all', 'completed', 'active', 'all'] as const) {
    requireWeb(map[view], 'FILTER')
    await click(b, map[view])
    await observe(b, shape, (items) => equal(items, filtered(all, view)))
  }
  return map as Record<View, string>
}

// Try Enter first. An app that requires its add button gets a new context per
// candidate. Only a complete add, check, filter and uncheck cycle is accepted.
export async function discover(...args: Parameters<typeof board>): Promise<Profile> {
  const first = 'Check ' + randomUUID().slice(0, 8)
  const second = 'Check ' + randomUUID().slice(0, 8)
  const one = { text: first, completed: false },
    two = { text: second, completed: false }
  const candidates = ['enter']
  let domDigest = ''
  for (const add of candidates) {
    const b = await board(...args)
    try {
      const start = await initial(b)
      if (!domDigest) {
        domDigest = start.domDigest
        requireWeb(start.buttons.length <= 4)
        candidates.push(...start.buttons)
      }
      requireWeb(domDigest === start.domDigest, 'CHANGED')
      try {
        await insert(b, add, first)
        await observe(b, undefined, (items) => equal(items, [one]))
      } catch (e) {
        await b.check()
        if (e instanceof WebFailure && e.message === 'LIVE_WEB_UNVERIFIED') continue
        throw e
      }
      await insert(b, add, second)
      const pair = await observe(
        b,
        undefined,
        (items) => equal(items, [one, two]) || equal(items, [two, one]),
      )
      requireWeb(pair.shape)
      const prepend = pair.items[0]!.text === second
      await toggle(b, pair.shape, first)
      const checked = pair.items.map((item) => ({ ...item, completed: item.text === first }))
      await observe(b, pair.shape, (items) => equal(items, checked))
      const modes = await filters(b, pair.shape, checked)
      await toggle(b, pair.shape, first)
      await observe(b, pair.shape, (items) => equal(items, pair.items))
      return { domDigest, add, rowShape: pair.shape, prepend, filters: modes }
    } finally {
      await b.close()
    }
  }
  throw new WebFailure('LIVE_WEB_UNSUPPORTED')
}
