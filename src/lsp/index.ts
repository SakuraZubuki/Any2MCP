import { z } from 'zod'
import {
  address,
  languages,
  lspContract,
  operations,
  profiles,
  version,
  type LspContract,
} from './model.js'
import { withServer } from './host.js'
import { replay, verifyMethods } from './probe.js'
import { checkText } from './text.js'
export { describeLsp, isLspIdentity, lspContract, type LspContract } from './model.js'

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
        const proofs = await verifyMethods(session, language, selected)
        for (const { operation, witnessDigest } of proofs) {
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
    const value = await withServer(c.language, (session) => replay(session, c, text))
    return { [c.outputs[0].name]: value }
  } catch (e) {
    throw new ExecutionFailure(code(e))
  }
}
