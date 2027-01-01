import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { identifier } from '../primitives.js'
import { VERSION } from '../version.js'
import { hash, jsonFile, source, type Source } from './local.js'
import type { LiveApp, LiveTool } from './types.js'

export type Grant = {
  linuxImage?: string
  withLinuxImage?: string
  confirmOpen?: boolean
  confirmEdit?: boolean
  confirmStore?: boolean
  confirmShare?: boolean
  readOnly?: boolean
}
export const proof = z.record(z.string(), z.json())
const action = z.strictObject({
  name: identifier,
  description: z.string().min(1).max(2048),
  mutates: z.boolean(),
  inputSchema: proof,
})
export const manifest = z
  .strictObject({
    version: z.literal(1),
    engine: z.literal(VERSION),
    source,
    storeId: z.string().uuid().optional(),
    visible: z.boolean(),
    explore: z.boolean().optional(),
    edit: z.boolean(),
    identity: proof,
    actions: z.array(action).min(1).max(80),
  })
  .refine(
    (m) =>
      m.source.type !== 'chain' || (m.edit && !m.visible && !m.explore && m.actions.length === 2),
  )
  .refine((m) => !m.storeId || (m.source.type === 'page' && m.edit))
  .refine((m) => m.source.type !== 'page' || !m.source.pages || !!m.explore)
export type Manifest = z.infer<typeof manifest>
export function authorize(o: Grant, edit: boolean) {
  if (!o.confirmOpen) throw new Error('LIVE_CONFIRM_OPEN')
  if (edit && !o.confirmEdit) throw new Error('LIVE_CONFIRM_EDIT')
}
export function describe(app: { tools: Omit<LiveTool, 'run'>[] }) {
  return app.tools.map((t) => ({
    name: t.name,
    description: t.description,
    mutates: t.mutates,
    inputSchema: z.toJSONSchema(z.strictObject(t.inputSchema), { io: 'input' }),
  }))
}
export const seal = (value: Manifest) => hash(JSON.stringify(value))
export async function pinnedLive(directory: string, pin: string) {
  const parsed = manifest.safeParse(await jsonFile(join(directory, 'live.json')))
  if (!parsed.success || seal(parsed.data) !== pin) throw new Error('LIVE_PIN')
  return parsed.data
}
export function desktop(s: Source): s is Extract<Source, { type: 'desktop' | 'chain' }> {
  return s.type === 'desktop' || s.type === 'chain'
}
export function desktopMode(source: Source) {
  if (source.type !== 'desktop') return
  if (source.learnText || source.discoverText) return 'text'
  if (
    source.task ||
    source.operationApproval ||
    source.discoverEffects ||
    source.formResult ||
    source.suggestions
  )
    return 'task'
}
export async function loadLive(directory: string, pin: string, grant: Grant) {
  const m = await pinnedLive(directory, pin)
  if (m.source.type === 'chain' && grant.confirmShare !== true) throw Error('LIVE_CONFIRM_SHARE')
  if (desktop(m.source) && m.source.image !== grant.linuxImage) throw Error('DESKTOP_IMAGE_GRANT')
  if ((m.source.type === 'chain' ? m.source.withImage : undefined) !== grant.withLinuxImage)
    throw Error('DESKTOP_IMAGE_GRANT')
  if (grant.readOnly && !m.storeId) throw new Error('LIVE_STORE_TARGET')
  // Opening a scoped dialog activates a menu item even for a read-only preview.
  authorize(
    grant,
    (m.edit && !grant.readOnly) || (m.source.type === 'desktop' && !!m.source.openDialog),
  )
  if (m.storeId && !grant.confirmStore) throw new Error('LIVE_CONFIRM_STORE')
  if (grant.readOnly) return { ...m, edit: false, actions: m.actions.filter((a) => !a.mutates) }
  return m
}
export function verifyApp(m: Manifest, app: LiveApp) {
  const current = describe(app)
  if (
    (m.storeId && !app.saveData) ||
    (m.source.type === 'chain' && !isDeepStrictEqual(m.actions, current)) ||
    !isDeepStrictEqual(app.identity, m.identity) ||
    m.actions.some(
      (a) =>
        !isDeepStrictEqual(
          a,
          current.find((t) => t.name === a.name),
        ) ||
        (a.mutates && !m.edit),
    )
  )
    throw new Error('LIVE_CHANGED')
}
