import type { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  ErrorCode,
  McpError,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import type { openStudio } from './workspace.js'

const prompts = [
  {
    name: 'teach_from_examples',
    description: '从示范生成一个独立的 MCP 工具',
    text: '请先查看 any2mcp://catalog/index 中已批准的来源，按需读取对应分组。请我给出任务名、至少两组无敏感内容的训练输入和输出，以及另一组独立验证用例。若我观察到相邻操作间传递的值，把它们按顺序放在训练行的 via 数组，最后一行必须完全留出。确认样例可以交给选中的工具、我同意在工作区创建新任务后，再调用 a2m_learn。报告实际步骤、验证计数、任务摘要和配置位置。',
  },
  {
    name: 'compare_routes',
    description: '为有歧义的任务选择下一条示范',
    text: '请根据此前有歧义的示范，向我索取可安全试用的新输入。核对没有重复和留出输入后，调用 a2m_compare。说明分歧字段和建议核实的输入。等我独立核实正确答案后，把这一条插到末条留出之前。若报告含 unitQuestions，请我按步骤明确源单位和目标单位，把经我确认的 step、from、to 放入 conversions 后重新验证。没有证据时保持未决，不要推测业务答案。',
  },
  {
    name: 'verify_after_change',
    description: '软件更新后验证已生成的任务',
    text: '请使用我已经审核的任务名和任务 pin，向我索取新的非敏感输入与独立预期输出。用 a2m_check 复验，报告成功、失败和受影响的字段。若版本变化或授权失效，请停止并说明需重新审核的部分。不要直接修改摘要或覆盖旧任务。',
  },
]

// Resources are views of the pinned declarations only. No URI is translated to
// a local file, no peer help text enters the prompts, and no tool is called.
export function registerDiscovery(server: Server, app: Awaited<ReturnType<typeof openStudio>>) {
  const { pin, tools } = app.list()
  const uri = (key: string) => 'any2mcp://catalog/' + key
  const mimeType = 'application/json'
  const groups = [...new Set(tools.map((t) => t.provider))].sort().map((provider) => {
    const members = tools.filter((t) => t.provider === provider)
    return { provider, count: members.length, uri: uri(provider), members }
  })
  const index = { pin, total: tools.length, groups: groups.map(({ members: _, ...item }) => item) }
  const entries = [
    {
      uri: uri('index'),
      name: 'approved_catalog',
      description: 'Approved providers, operation counts, revision and resource links.',
      mimeType,
    },
    ...groups.map((g) => ({
      uri: g.uri,
      name: 'catalog_' + g.provider,
      description:
        g.count + ' approved ' + g.provider + ' operations with fields and fingerprints.',
      mimeType,
    })),
  ]
  const pages = new Map<string, string>([[uri('index'), JSON.stringify(index)]])
  for (const group of groups)
    pages.set(group.uri, JSON.stringify({ pin, provider: group.provider, tools: group.members }))
  async function current() {
    try {
      await app.recheck()
    } catch {
      throw new McpError(ErrorCode.InternalError, 'STUDIO_REVISION_UNAVAILABLE')
    }
  }
  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    await current()
    return { resources: entries }
  })
  server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
    resourceTemplates: [],
  }))
  server.setRequestHandler(ReadResourceRequestSchema, async ({ params }) => {
    const text = pages.get(params.uri)
    if (text === undefined) throw new McpError(ErrorCode.InvalidParams, 'STUDIO_RESOURCE_UNKNOWN')
    await current()
    return { contents: [{ uri: params.uri, mimeType, text }] }
  })
  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: prompts.map(({ name, description }) => ({ name, description, arguments: [] })),
  }))
  server.setRequestHandler(GetPromptRequestSchema, async ({ params }) => {
    const entry = prompts.find((p) => p.name === params.name)
    if (!entry || Object.keys(params.arguments ?? {}).length)
      throw new McpError(ErrorCode.InvalidParams, 'STUDIO_PROMPT_UNKNOWN')
    return {
      description: entry.description,
      messages: [{ role: 'user', content: { type: 'text', text: entry.text } }],
    }
  })
}
