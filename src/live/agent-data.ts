import { completion, record } from './agent-model.js'

const modes = ['read', 'update', 'create', 'remove'] as const
export type DataIntent = (typeof modes)[number]
export type StoredAction = 'read' | 'navigate' | 'change' | 'create' | 'remove'
export type StoredTool = { name: string; action: StoredAction; window: string }

// This pass only narrows an already approved catalog. The model receives
// the original request, never page text, labels or stored application data.
export async function savedScope(stored: StoredTool[], goal: string, port: number, model: string) {
  const windows = [...new Set(stored.map((t) => t.window))]
  const blocked = new Set<string>()
  const removals = new Set<string>()
  const intents: Record<string, DataIntent> = {}
  if (stored.length && stored.every((t) => t.action === 'read' || t.action === 'navigate')) {
    for (const w of windows) intents[w] = 'read'
    return { blocked, removals, intents }
  }
  if (windows.length) {
    // Some decoders silently change paired quotes while copying a phrase.
    // For short quoted requests to one app, keep the original request as a
    // literal choice. Do not accept a normalized or approximate quotation.
    const whole = windows.length === 1 && goal.length <= 512 && /["“”‘’「」『』]/u.test(goal)
    const answer = await completion(
      port,
      model,
      [
        {
          role: 'system',
          content:
            '请提取用户要求每个应用执行的操作。app 是当前应用，first 第一窗口，second 第二窗口。quote 必须逐字摘录用户要求修改数据的完整短句，包括体现动作的动词。如果没有修改则摘录查看内容的文字。action 按该短句分类：更新已有内容、编辑、勾选、标成完成属于 update；明确新建记录属于 create；明确删除记录属于 remove；仅查看、回答或作为复制来源属于 read。注意先读再改是 update，要求不新建并修改已有信息也是 update。',
        },
        { role: 'user', content: goal },
      ],
      {
        type: 'object',
        properties: Object.fromEntries(
          windows.map((k) => [
            k,
            {
              type: 'object',
              properties: {
                quote: whole ? { enum: [goal] } : { type: 'string' },
                action: { type: 'string', enum: modes },
              },
              required: ['quote', 'action'],
              additionalProperties: false,
            },
          ]),
        ),
        required: windows,
        additionalProperties: false,
      },
    )
    if (!record(answer) || Object.keys(answer).length !== windows.length)
      throw new Error('LIVE_AGENT_INTENT')
    for (const key of windows) {
      const evidence = answer[key]
      if (
        !record(evidence) ||
        typeof evidence.quote !== 'string' ||
        !evidence.quote.trim() ||
        (whole ? goal !== evidence.quote : !goal.includes(evidence.quote))
      )
        throw new Error('LIVE_AGENT_INTENT')
      const intent = evidence.action as DataIntent
      if (!modes.includes(intent)) throw new Error('LIVE_AGENT_INTENT')
      intents[key] = intent
    }
    for (const t of stored) {
      const intent = intents[t.window]
      if (t.action === 'read' || t.action === 'navigate') continue
      if (t.action === 'remove') removals.add(t.name)
      if (
        intent === 'read' ||
        (t.action === 'create' && intent !== 'create') ||
        (t.action === 'remove' && intent !== 'remove')
      )
        blocked.add(t.name)
    }
  }
  return { blocked, removals, intents }
}
