import { z } from 'zod'
import {
  address,
  hash,
  languages,
  lspContract,
  operations,
  profiles,
  version,
  type Language,
  type LspContract,
  type Operation,
} from './model.js'
import { withServer, type Session } from './host.js'
import { checkText, render } from './text.js'
export { describeLsp, isLspIdentity, lspContract, type LspContract } from './model.js'

const fixtures = {
  json: [
    ['{\n"bins":{"held":4}\n}', '{\n  "bins": {\n    "held": 4\n  }\n}', ['bins', 'held']],
    ['{\n"desk":{"color":"蓝"}\n}', '{\n  "desk": {\n    "color": "蓝"\n  }\n}', ['desk', 'color']],
  ],
  css: [
    ['.stock{\ncolor:red;\n}', '.stock {\n  color: red;\n}', ['.stock']],
    ['.order{\nmargin:0;\n}', '.order {\n  margin: 0;\n}', ['.order']],
  ],
  html: [
    ['<main>\n<h1>Store</h1>\n</main>', '<main>\n  <h1>Store</h1>\n</main>', ['main', 'h1']],
    [
      '<section>\n<p>Desk</p>\n</section>',
      '<section>\n  <p>Desk</p>\n</section>',
      ['section', 'p'],
    ],
  ],
} as const

async function witness(session: Session, language: Language, operation: Operation) {
  if (!session.available.includes(operation)) throw new Error('LSP_CAPABILITY')
  const results = []
  for (const [text, formatted, names] of fixtures[language]) {
    const result = render(language, operation, text, await session.apply(operation, text))
    const correct =
      operation === 'format'
        ? result === formatted
        : operation === 'symbols'
          ? JSON.stringify(JSON.parse(result).map((s: { name: string }) => s.name)) ===
            JSON.stringify(names)
          : result === '[{"startLine":0,"endLine":1}]'
    if (!correct) throw new Error('LSP_PROBE')
    results.push(result)
  }
  return hash(JSON.stringify([language, operation, session.available, results]))
}

type Tool = { name: string; path: string; contract: LspContract }
export async function discoverLsp(
  only?: readonly string[],
): Promise<{ tools: Tool[]; report: unknown }> {
  const tools: Tool[] = []
  const report = []
  for (const language of languages) {
    const selected = operations.filter((op) => !only || only.includes(address(language, op).name))
    if (!selected.length) continue
    try {
      const observed = await withServer(language, async (session) => {
        const verified: Tool[] = []
        for (const operation of selected) {
          if (!session.available.includes(operation)) continue
          const witnessDigest = await witness(session, language, operation).catch(() => null)
          if (!witnessDigest) continue
          const contract = lspContract.parse({
            provider: 'lsp',
            operation,
            language,
            version,
            ...profiles[language],
            witnessDigest,
            inputs: [{ name: 'text', min: 1, max: 4096 }],
            outputs: [{ name: operation === 'format' ? 'text' : 'result', min: 1, max: 4096 }],
          })
          verified.push({ ...address(language, operation), contract })
        }
        return { verified, advertised: session.available }
      })
      tools.push(...observed.verified)
      report.push({
        language,
        version,
        ...profiles[language],
        advertised: observed.advertised,
        verified: observed.verified.map((t) => t.contract.operation),
      })
    } catch (error) {
      report.push({ language, error: code(error) })
    }
  }
  return { tools, report }
}
function code(e: unknown) {
  return e instanceof Error && /^LSP_[A-Z_]+$/.test(e.message) ? e.message : 'LSP_FAILED'
}
export async function runLsp(
  contract: LspContract,
  input: Record<string, string>,
): Promise<Record<string, string>> {
  const { ExecutionFailure } = await import('../browser.js')
  const spec = lspContract.safeParse(contract)
  if (!spec.success) throw new ExecutionFailure('LSP_CONTRACT')
  const c = spec.data
  const args = z.strictObject({ text: z.string().min(1).max(4096) }).safeParse(input)
  if (!args.success || !checkText(c.language, args.data.text))
    throw new ExecutionFailure('LSP_INPUT')
  const text = args.data.text
  try {
    const value = await withServer(c.language, async (session) => {
      if ((await witness(session, c.language, c.operation)) !== c.witnessDigest)
        throw new Error('LSP_CHANGED')
      return render(c.language, c.operation, text, await session.apply(c.operation, text))
    })
    return { [c.outputs[0].name]: value }
  } catch (e) {
    throw new ExecutionFailure(code(e))
  }
}
