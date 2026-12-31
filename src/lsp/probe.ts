import { hash, type Language, type Operation } from './model.js'
import type { Session } from './host.js'
import { render } from './text.js'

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

type Proof = { language: Language; operation: Operation; witnessDigest: string }

export async function verifyMethods(session: Session, language: Language, selected: Operation[]) {
  const verified: Proof[] = []
  for (const operation of selected) {
    if (!session.available.includes(operation)) continue
    const witnessDigest = await witness(session, language, operation).catch(() => undefined)
    if (witnessDigest) verified.push({ language, operation, witnessDigest })
  }
  return verified
}

export async function replay(
  session: Session,
  { language, operation, witnessDigest }: Proof,
  text: string,
) {
  if ((await witness(session, language, operation)) !== witnessDigest)
    throw new Error('LSP_CHANGED')
  return render(language, operation, text, await session.apply(operation, text))
}
