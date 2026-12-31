import { isDeepStrictEqual as equal } from 'node:util'
import type { DataIntent } from './agent-data.js'
import { completion, record, type ObjectValue } from './agent-model.js'

export const finder = /^(?:first_|second_)?web_search_documents$/

// A search plan can narrow the next available actions. The prior intent and
// MCP tool grants remain authoritative for both windows throughout the task.
export class DocumentQuery {
  matches?: string[]
  private opened = false
  private constructor(
    readonly prefix: string,
    readonly query: string,
    private original: { active: string; titles: string[] },
  ) {}
  get name() {
    return this.prefix + 'search_documents'
  }
  get opener() {
    return this.prefix + 'open_document'
  }
  get pending() {
    if (!this.matches) return { tool: this.name, query: this.query }
    if (this.matches.length === 1 && !this.opened)
      return { tool: this.opener, row: this.matches[0] }
  }

  static async plan(
    goal: string,
    initial: Record<string, ObjectValue>,
    intents: Record<string, DataIntent>,
    active: Map<string, Set<string>>,
    port: number,
    model: string,
  ) {
    const candidates = []
    for (const [prefix, names] of active) {
      const w = prefix === 'web_' ? 'app' : prefix.split('_')[0]!
      if (!['read', 'update'].includes(intents[w] ?? '') || !names.has(prefix + 'search_documents'))
        continue
      const docs = initial[prefix + 'read']?.documents
      if (!record(docs) || !Array.isArray(docs.titles) || typeof docs.active !== 'string')
        throw new Error('LIVE_AGENT_VIEW')
      if (docs.titles.some((t) => goal.includes(t))) continue
      candidates.push({ prefix, active: docs.active, titles: docs.titles })
    }
    // With multiple eligible search windows, do not guess which one's
    // application should receive a fragment of the user's instructions.
    if (candidates.length !== 1) return
    const { prefix, active: selected, titles } = candidates[0]!
    const result = await completion(
      port,
      model,
      [
        {
          role: 'system',
          content:
            '判断用户是否要求按原文片段查找一篇文档。如果是，query 逐字复制用于检索的词或短语，去掉外层引号，不要包含操作说明、替换后的内容或问题。只查看当前文档、编辑当前内容、浏览目录、按大致主题查阅或没有指定检索内容时返回空字符串。',
        },
        { role: 'user', content: goal },
      ],
      {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
        additionalProperties: false,
      },
    )
    if (!record(result) || Object.keys(result).length !== 1 || typeof result.query !== 'string')
      throw new Error('LIVE_AGENT_QUERY')
    const q = result.query
    if (q === '') return
    if (
      q.length > 120 ||
      q.trim() !== q ||
      /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(q) ||
      !goal.includes(q)
    )
      throw new Error('LIVE_AGENT_QUERY')
    return new DocumentQuery(prefix, q, { active: selected, titles })
  }

  permits(name: string, input?: ObjectValue) {
    if (!this.matches) return name === this.name && (!input || input.query === this.query)
    if (this.matches.length !== 1) return false
    if (!this.opened) return name === this.opener && (!input || input.row === this.matches[0])
    return name !== this.opener && name !== this.name
  }

  observe(name: string, output: ObjectValue, rows: Map<string, Set<string>>) {
    if (this.opened || !name.startsWith(this.prefix)) return
    const docs = output.documents
    if (
      !record(docs) ||
      output.applied !== true ||
      !Array.isArray(docs.titles) ||
      !equal([...docs.titles].sort(), [...this.original.titles].sort())
    )
      throw new Error('LIVE_AGENT_VIEW')
    if (name === this.name) {
      const matches = output.matches
      if (
        output.query !== this.query ||
        docs.active !== this.original.active ||
        !equal(docs.titles, this.original.titles) ||
        !Array.isArray(matches) ||
        new Set(matches).size !== matches.length ||
        matches.some((t) => !this.original.titles.includes(t))
      )
        throw new Error('LIVE_AGENT_VIEW')
      this.matches = matches
      if (matches.length !== 1)
        return (
          'The search found ' +
          matches.length +
          ' matches. Report the actual matches. No document was changed. Ask for a more specific term if needed.'
        )
      if (matches[0] !== docs.active) {
        const titles = rows.get(this.opener)
        if (!titles?.has(matches[0])) throw new Error('LIVE_AGENT_DOCUMENT')
        for (const t of titles) if (t !== matches[0]) titles.delete(t)
        return (
          'Open the single matching title ' +
          JSON.stringify(matches[0]) +
          ' now. Its editor is not open yet.'
        )
      }
    }
    // A title alone is insufficient. The selected document must actually
    // contain the supplied phrase before any follow-up write is permitted.
    const includes = (text: unknown) =>
      typeof text === 'string' && text.toLowerCase().includes(this.query.toLowerCase())
    if (
      docs.active !== this.matches?.[0] ||
      !Array.isArray(output.controls) ||
      (!includes(docs.active) &&
        !output.controls.some(
          (c) => record(c) && c.kind === 'text' && c.tool !== this.name && includes(c.value),
        ))
    )
      throw new Error('LIVE_AGENT_DOCUMENT')
    this.opened = true
    return 'The matching document is open. Use the current editor values to complete the request.'
  }
}
