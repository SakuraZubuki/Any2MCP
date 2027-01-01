import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { ensureDesktop as check, type DesktopView } from './desktop-host.js'
import type { TaskBinding } from './desktop-task.js'
import type { LiveApp, LiveTool } from './types.js'

export type Adjustment = {
  kind: 'choice' | 'range'
  label: string
  tool: string
  description: string
  schema: z.ZodType<string | number>
  value: (view: DesktopView) => string | number
  set: (before: DesktopView, value: string | number) => Promise<DesktopView>
}

// A single session owns the full observation. A successful setter must verify
// its own effect and leave all other controls, including other tools, intact.
export function serveAdjustments(
  b: TaskBinding,
  identity: LiveApp['identity'],
  settings: Adjustment[],
): LiveApp {
  let last = b.start,
    busy = false,
    closed = false
  const changed = settings[0]!.kind === 'choice' ? 'CHOICE_CHANGED' : 'STEPPER_CHANGED'
  async function close() {
    if (!closed) {
      closed = true
      await b.close()
    }
  }
  async function run(setting?: Adjustment, value?: number | string) {
    check(!busy && !closed, 'SESSION')
    busy = true
    try {
      check(same(await b.read(), last), changed)
      const applied = !!setting && value !== undefined && setting.value(last) !== value
      if (applied) {
        last = await setting.set(last, value)
        check(setting.value(last) === value, changed)
      }
      const controls = settings.map(({ kind, label, tool, value }) => ({
        kind,
        label,
        tool,
        value: String(value(last)),
      }))
      return {
        title: last.title,
        text: controls.map((c) => c.value).join('\n'),
        controls,
        ...(setting ? { applied, ...(!applied ? { reason: 'Already set.' } : {}) } : {}),
      }
    } catch (e) {
      await close()
      throw e
    } finally {
      busy = false
    }
  }
  function setter(setting: Adjustment): LiveTool {
    const inputSchema = { value: setting.schema }
    return {
      name: setting.tool,
      description: setting.description,
      mutates: true,
      inputSchema,
      run: async (args) => {
        const parsed = z.strictObject(inputSchema).safeParse(args)
        check(parsed.success, 'INPUT')
        return run(setting, parsed.data.value)
      },
    }
  }
  return {
    identity,
    close,
    tools: [
      {
        name: 'desktop_read',
        description:
          settings[0]!.kind === 'choice'
            ? 'Read the current selection and any observed numeric setting.'
            : 'Read the observed numeric setting.',
        mutates: false,
        inputSchema: {},
        run: async (args) => {
          check(!Object.keys(args).length, 'INPUT')
          return run()
        },
      },
      ...settings.map(setter),
    ],
  }
}
