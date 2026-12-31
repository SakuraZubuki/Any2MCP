import { completion, record, type ObjectValue } from './agent-model.js'
import type { DataIntent } from './agent-data.js'

// The model identifies two literal user-supplied fragments. Only the original
// editor can supply the surrounding text, including whitespace and newlines.
export class Replacement {
  private field?: string
  private expected?: string
  private title?: string
  private previous?: string
  done = false
  private constructor(
    readonly prefix: string,
    readonly before: string,
    readonly after: string,
  ) {}

  static async plan(
    initial: Record<string, ObjectValue>,
    intents: Record<string, DataIntent>,
    goal: string,
    port: number,
    model: string,
  ) {
    const inputs = Object.entries(initial).filter(([reader, v]) => {
      const w = reader === 'web_read' ? 'app' : reader.split('_')[0]!
      return (
        intents[w] === 'update' &&
        record(v.documents) &&
        Array.isArray(v.controls) &&
        v.controls.filter(
          (c) =>
            record(c) &&
            c.kind === 'text' &&
            typeof c.tool === 'string' &&
            c.tool.startsWith(reader.slice(0, -4) + 'set_'),
        ).length === 2
      )
    })
    if (inputs.length !== 1) return
    const output = await completion(
      port,
      model,
      [
        {
          role: 'system',
          content:
            '提取用户要求的一对新旧片段。before、after 都必须在用户原文中连续出现，不能补全、扩写或添加标点。比如“把活动从明天改成后天”返回 before 为明天，after 为后天。将标题或正文中的一次替换视为片段修改。其他请求返回两个空串。',
        },
        { role: 'user', content: goal },
      ],
      {
        type: 'object',
        properties: { before: { type: 'string' }, after: { type: 'string' } },
        required: ['before', 'after'],
        additionalProperties: false,
      },
    )
    if (
      !record(output) ||
      Object.keys(output).length !== 2 ||
      typeof output.before !== 'string' ||
      typeof output.after !== 'string'
    )
      throw Error('LIVE_AGENT_REPLACE')
    const { before, after } = output
    if (!before && !after) return
    if (!before || !after || before === after || !goal.includes(before) || !goal.includes(after))
      throw Error('LIVE_AGENT_REPLACE')
    return new Replacement(inputs[0]![0].slice(0, -4), before, after)
  }

  prepare(view: ObjectValue, values: Map<string, Set<string>>) {
    if (this.done) return
    if (this.field) values.delete(this.field)
    this.field = undefined
    if (
      !Array.isArray(view.controls) ||
      !record(view.documents) ||
      typeof view.documents.active !== 'string'
    )
      throw Error('LIVE_AGENT_VIEW')
    const fields = view.controls
      .filter(record)
      .filter(
        (c) =>
          c.kind === 'text' &&
          typeof c.tool === 'string' &&
          c.tool.startsWith(this.prefix + 'set_') &&
          typeof c.value === 'string' &&
          c.value.includes(this.before),
      )
    if (fields.length !== 1) return
    const text = fields[0]!.value as string
    const at = text.indexOf(this.before)
    if (at !== text.lastIndexOf(this.before)) return
    this.previous = text
    this.title = view.documents.active
    this.expected = text.slice(0, at) + this.after + text.slice(at + this.before.length)
    this.field = fields[0]!.tool as string
    values.set(this.field, new Set([this.expected]))
  }

  permits(name: string) {
    if (!name.startsWith(this.prefix)) return true
    if (name === this.prefix + 'read') return true
    return (
      !this.done &&
      (name === this.field ||
        name === this.prefix + 'open_document' ||
        name === this.prefix + 'search_documents')
    )
  }

  observe(name: string, output: ObjectValue, values: Map<string, Set<string>>) {
    if (!name.startsWith(this.prefix)) return
    if (name !== this.field) {
      this.prepare(output, values)
      return
    }
    if (
      output.applied !== true ||
      !Array.isArray(output.controls) ||
      !record(output.documents) ||
      !output.controls.some((c) => record(c) && c.tool === name && c.value === this.expected) ||
      output.documents.active !== (this.previous === this.title ? this.expected : this.title)
    )
      throw Error('LIVE_AGENT_REPLACE')
    this.done = true
    values.delete(name)
  }
}
