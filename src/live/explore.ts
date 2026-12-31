import { z } from 'zod'
import { launch } from '../browser.js'
import { address, board, digest, requireWeb, WebFailure, snapshot, type Board } from './web-page.js'
import { learn } from './explore-learn.js'
import {
  available,
  perform,
  profile,
  schemaFor,
  initialFocus,
  verifyFocus,
  settle,
  toolNames,
  valid,
  type Profile,
  type Evidence,
  type Step,
} from './explore-action.js'
import { readPanel, rejectedEdit, settleBody, verifyEdit } from './document-proof.js'
import { selectDocument } from './documents.js'
import { storageSample, verifyStorage, type WebData } from './web-data.js'
import { searchDocuments } from './document-search.js'
import type { Surface } from './surface.js'
import type { LiveApp, LiveTool } from './types.js'

function failure(e: unknown): never {
  if (e instanceof WebFailure) throw e
  throw new WebFailure('LIVE_WEB_PAGE')
}

function session(
  b: Board,
  identity: Profile,
  start: Surface,
  closeBrowser: () => Promise<void>,
  scope?: string[],
  workspace?: WebData,
): LiveApp {
  let focus = initialFocus(start)
  const names = toolNames(identity.actions)
  const learned = new Map(identity.actions.map((action) => [action.control.key, action]))
  const proof = identity.documents
  const navigate = 'web_open_document'
  const lookup = 'web_search_documents'
  const searchField = proof?.search && learned.get(proof.search.key)
  const canSearch = !!searchField && (!scope?.length || scope.includes(lookup))
  const canOpen = !!proof && (!scope?.length || scope.includes(navigate))
  const allowed = (key: string) =>
    (!scope?.length || scope.includes(names.get(key)!)) &&
    (!proof ||
      [proof.titleKey, proof.bodyKey, proof.createKey].includes(key) ||
      learned.get(key)?.control.kind === 'press')
  function inScope(e: Evidence) {
    if (!allowed(e.control.key)) return false
    // An editor might have been learned before a second record existed.
    // Its close action must have separate evidence to operate across rows.
    const family = focus?.origin?.control.family
    if (!e.dialogEffect || e.dialogEffect === 'opened') return true
    return (
      family === e.dialogOpener && (!family || !learned.get(family)?.secondRow || !!e.secondDialog)
    )
  }
  async function view(s: Surface) {
    const panel = proof && (await readPanel(b, s, proof))
    verifyFocus(s, focus)
    const controls = s.controls.map((c) => {
      const key = c.family ?? c.key
      const evidence = learned.get(key)
      const tool =
        canSearch &&
        panel &&
        searchField &&
        searchField.control.key === key &&
        available(c, searchField, s)
          ? lookup
          : evidence && inScope(evidence) && available(c, evidence, s)
            ? names.get(key)
            : undefined
      return {
        label: c.label,
        ...(c.destination ? { destination: c.destination } : {}),
        ...(c.row ? { row: c.row } : {}),
        kind: c.kind,
        value: c.value,
        ...(c.submit ? { submit: true } : {}),
        ...(c.disabled ? { disabled: true } : {}),
        ...(tool ? { tool } : {}),
      }
    })
    return {
      title: s.title,
      ...(s.path ? { path: s.path } : {}),
      ...(s.heading ? { heading: s.heading } : {}),
      ...(s.rowTitles ? { rowTitles: s.rowTitles } : {}),
      ...(s.dialog
        ? {
            dialog: {
              kind: s.dialog.kind,
              title: s.dialog.title,
              ...(focus?.origin ? { row: focus.origin.control.row } : {}),
            },
          }
        : {}),
      ...(s.highlights ? { highlights: s.highlights } : {}),
      text: s.text,
      ...(panel
        ? {
            documents: {
              active: panel.active,
              titles: panel.titles,
              ...(panel.offscreen?.length ? { offscreen: panel.offscreen } : {}),
            },
          }
        : {}),
      controls: [
        ...controls,
        ...(panel && canOpen
          ? panel.titles
              .filter((t) => t !== panel.active)
              .map((row) => ({
                kind: 'document',
                label: 'Open document',
                row,
                tool: navigate,
              }))
          : []),
      ],
    }
  }
  let closed = false,
    busy = false
  async function close() {
    if (closed) return
    closed = true
    await closeBrowser()
  }
  async function use<T>(fn: () => Promise<T>) {
    requireWeb(!closed, 'CLOSED')
    requireWeb(!busy, 'BUSY')
    busy = true
    const timer = setTimeout(() => void close(), 15000)
    try {
      return await fn()
    } catch (e) {
      if (!(e instanceof WebFailure && e.message === 'LIVE_WEB_INPUT')) await close()
      failure(e)
    } finally {
      clearTimeout(timer)
      busy = false
    }
  }
  function action(e: Evidence): LiveTool {
    const c = e.control,
      name = names.get(c.key)!
    const inputSchema = schemaFor(c)
    const targeted = proof && c.key !== proof.createKey
    if (targeted)
      inputSchema.document = z
        .string()
        .min(1)
        .max(120)
        .optional()
        .describe('Exact active title. Required for multiple documents.')
    const remove =
      c.kind === 'press' &&
      !e.dialogEffect &&
      (e.rowEffect === 'unavailable' ||
        /\b(delete|remove|erase|clear|discard|trash)\b|删除|清空|移除|丢弃/iu.test(c.label))
    const verb =
      c.kind === 'link'
        ? 'Follow link'
        : c.submit
          ? 'Submit the completed form using'
          : c.kind === 'press'
            ? 'Press'
            : c.kind === 'radio'
              ? 'Choose'
              : 'Set'
    const hints = e.path
      .slice(0, -1)
      .map((s) => learned.get(s.key)?.control.label)
      .filter(Boolean)
    const description = [
      verb +
        ' ' +
        JSON.stringify(c.label) +
        ' (' +
        (c.multiline ? 'multiline ' : '') +
        c.kind +
        ').',
      targeted &&
        'Use document=documents.active when multiple titles are visible. Open the intended document first.',
      e.sourcePage && 'Available on ' + e.sourcePage + '.',
      e.arrivedAt &&
        'Opens ' + e.arrivedAt + ' in the same window. Read the returned page before continuing.',
      c.row &&
        'Use the exact row title shown for this tool in the current controls. Never use a position.',
      e.example && 'Observed text change: ' + JSON.stringify(e.example) + '.',
      e.dialogEffect === 'opened' && 'Opens a dialog. Inspect its controls before editing.',
      e.dialogKey &&
        e.dialogEffect !== 'opened' &&
        'Available inside the dialog' +
          (e.dialogTitle ? ' ' + JSON.stringify(e.dialogTitle) : '') +
          '.',
      e.dialogEffect === 'updated' && 'Closes the dialog. An edited row changed during trials.',
      e.dialogEffect === 'unchanged' &&
        'Closes the dialog. The original row remained unchanged during trials.',
      e.dialogEffect === 'closed' && 'Closes the dialog. Verify the result separately.',
      c.submit && !e.dialogKey && 'Fill the fields first. This action is needed to save the form.',
      c.hint && 'Hint: ' + JSON.stringify(c.hint) + '.',
      c.step && 'Step ' + c.step + '.',
      hints.length && 'Observed after ' + JSON.stringify(hints) + '.',
      e.revealed.length && 'May reveal ' + JSON.stringify(e.revealed.slice(0, 3)) + '.',
      'Returns the current visible state. Only use when available.',
    ]
      .filter(Boolean)
      .join(' ')
      .slice(0, 2000)
    return {
      name,
      description,
      inputSchema,
      mutates: true,
      // A disappearing row may also be a move or filter. Treat it as a
      // possible removal when planning a task on saved application data.
      ...(remove
        ? { storeHint: 'remove' as const }
        : proof?.createKey === c.key ||
            (c.kind === 'press' &&
              /\b(new|add|create|insert)\b|新增|新建|添加|创建/iu.test(c.label))
          ? { storeHint: 'create' as const }
          : {}),
      run: (input) =>
        use(async () => {
          const value = input.value as Step['value']
          requireWeb(
            allowed(c.key) &&
              z.strictObject(inputSchema).safeParse(input).success &&
              valid(c, value),
            'INPUT',
          )
          const before = await settle(b)
          verifyFocus(before, focus)
          const panel = proof && (await readPanel(b, before, proof))
          const reason = proof && rejectedEdit(proof, panel, c.key, input.document, value)
          if (reason) return { applied: false, reason, ...(await view(before)) }
          const matches = before.controls.filter(
            (x) => (x.family ?? x.key) === c.key && x.row === input.row,
          )
          const current = matches.length === 1 ? matches[0] : undefined
          if (!current || !inScope(e) || !available(current, e, before))
            return {
              applied: false,
              reason: 'Control unavailable. Check current tools.',
              ...(await view(before)),
            }
          if (
            (value !== undefined && current.value === value) ||
            (c.kind === 'radio' && current.value === true)
          )
            return { applied: false, reason: 'Already set.', ...(await view(before)) }
          try {
            const origin = focus?.origin
            const {
              after: immediate,
              effect,
              focus: next,
              returned,
            } = await perform(b, before, { key: current.key, value }, focus)
            const after =
              proof?.bodyKey === current.key ? await settleBody(b, immediate) : immediate
            requireWeb(effect.rowEffect === e.rowEffect, 'ROW_EFFECT')
            const unchanged = effect.dialogEffect === 'unchanged' && e.dialogEffect === 'updated'
            requireWeb(
              effect.dialogKey === e.dialogKey &&
                (unchanged || effect.dialogEffect === e.dialogEffect),
              'DIALOG_EFFECT',
            )
            if (proof)
              verifyEdit(proof, panel, await readPanel(b, after, proof), c.key, value, remove)
            focus = next
            const lines = (s: Surface) =>
              s.text
                .split(/\n+/)
                .map((x) => x.trim())
                .filter(Boolean)
            const prior = new Set(lines(returned ? origin!.before : before))
            const addedLines = lines(after).filter(
              (line) => !prior.has(line) && !after.controls.some((x) => x.label === line),
            )
            const changedValues =
              c.kind === 'press'
                ? after.controls
                    .filter(
                      (x) =>
                        x.value !== '' &&
                        x.value !== undefined &&
                        before.controls.some((y) => y.key === x.key && y.value !== x.value),
                    )
                    .map(({ label, value, row }) => ({ label, value, ...(row ? { row } : {}) }))
                : []
            return {
              applied: true,
              ...(current.destination ? { navigated: { from: before.path, to: after.path } } : {}),
              ...(current.row
                ? { row: current.row, rowEffect: effect.rowEffect, otherRows: effect.otherRows }
                : {}),
              ...returned,
              ...(effect.dialogEffect ? { dialogEffect: effect.dialogEffect } : {}),
              ...(unchanged ? { reason: 'Dialog closed. No row change was observed.' } : {}),
              ...(changedValues.length ? { changedValues } : {}),
              ...(addedLines.length ? { addedLines } : {}),
              ...(await view(proof ? await settle(b) : after)),
            }
          } catch (error) {
            // A repeated press can be a no-op in a different state. Read it back,
            // never press a second time or mark an unchanged screen as success.
            if (error instanceof WebFailure && error.message === 'LIVE_WEB_UNVERIFIED') {
              const now = await settle(b)
              if (digest(before) === digest(now))
                return {
                  applied: false,
                  reason: 'No observed change. Do not retry.',
                  ...(await view(now)),
                }
            }
            throw error
          }
        }),
    }
  }
  function openDocument(): LiveTool {
    const inputSchema = { row: z.string().min(1).max(120) }
    return {
      name: navigate,
      mutates: false,
      inputSchema,
      description:
        'Open another document by its exact sidebar title (row), scrolling when needed. Read documents.active and its current fields before editing. Does not save.',
      run: (input) =>
        use(async () => {
          const { row } = z.strictObject(inputSchema).parse(input)
          const before = await settle(b)
          const panel = await readPanel(b, before, proof!)
          if (!panel || row === panel.active || !panel.titles.includes(row))
            return {
              applied: false,
              reason: 'Choose a different visible document by exact title.',
              ...(await view(before)),
            }
          const saved = workspace ? undefined : await storageSample(b)
          const { after } = await selectDocument(b, before, panel, row)
          if (workspace) await workspace.verifyUnchanged(b)
          else await verifyStorage(b, saved)
          return {
            applied: true,
            switched: {
              from: panel.active,
              to: row,
              ...(panel.offscreen?.includes(row) ? { scrolled: true } : {}),
            },
            ...(await view(after)),
          }
        }),
    }
  }
  function queryDocuments(field: Evidence): LiveTool {
    const inputSchema = {
      query: z
        .string()
        .trim()
        .min(1)
        .max(Math.min(120, field.control.maxLength ?? 120))
        .regex(/^[^\p{Cc}\p{Cf}\u2028\u2029]+$/u),
    }
    return {
      name: lookup,
      mutates: false,
      inputSchema,
      description:
        'Search document titles and bodies in this app by literal text. Returns matching titles and clears the filter. Open the desired result separately to read its body.',
      run: (input) =>
        use(async () => {
          const { query } = z.strictObject(inputSchema).parse(input)
          const before = await settle(b)
          const panel = await readPanel(b, before, proof!)
          if (!panel || !valid(field.control, query))
            return {
              applied: false,
              reason: 'No available search field or invalid query.',
              ...(await view(before)),
            }
          const { matches, after } = await searchDocuments(b, before, panel, field, query)
          await workspace?.verifyUnchanged(b)
          return { applied: true, query, matches, ...(await view(after)) }
        }),
    }
  }
  const tools: LiveTool[] = [
    {
      name: 'web_read',
      description:
        'Read the current page text, values, and available actions. Use when unsure about the current view.',
      inputSchema: {},
      mutates: false,
      run: (input) =>
        use(async () => {
          requireWeb(!Object.keys(input).length, 'INPUT')
          return view(await settle(b))
        }),
    },
    ...(canOpen ? [openDocument()] : []),
    ...(canSearch && searchField ? [queryDocuments(searchField)] : []),
    ...identity.actions.filter((a) => allowed(a.control.key)).map(action),
  ]
  return {
    identity,
    tools,
    close,
    screenshot: () =>
      use(async () => {
        await settle(b)
        const bytes = await b.page.screenshot({ type: 'png', fullPage: false, timeout: 3000 })
        await b.check()
        return bytes
      }),
  }
}

export async function openExplorer(
  url: string,
  visible: boolean,
  edit: boolean,
  expected?: Record<string, unknown>,
  scope?: string[],
  pages?: string[],
  workspace?: WebData,
): Promise<LiveApp> {
  const target = address(url)
  let browser = await launch(visible && expected ? false : true).catch(failure)
  const close = () => browser.close().catch(() => {})
  const timeout = setTimeout(() => void close(), expected ? 30000 : 110000)
  try {
    const learned = expected ? profile.parse(expected) : undefined
    const source = await snapshot(browser, target, pages)
    if (learned) requireWeb(learned.resourceDigest === source.resourceDigest, 'CHANGED')
    let b = await board(browser, source)
    let start = await settle(b)
    const identity = learned ?? (await learn(browser, source, start, edit))
    if (!learned && visible) {
      await close()
      browser = await launch(false)
      b = await board(browser, source)
    }
    requireWeb(digest(await settle(b)) === identity.initial, 'CHANGED')
    // Always verify the original empty application first. Learned controls
    // are matched against the current data-bearing view on each invocation.
    if (workspace) {
      await b.close()
      b = await board(browser, source, workspace)
      start = await settle(b)
    }
    return {
      ...session(b, identity, start, close, scope, workspace),
      ...(workspace ? { saveData: () => workspace.capture(b) } : {}),
    }
  } catch (e) {
    await close()
    failure(e)
  } finally {
    clearTimeout(timeout)
  }
}
