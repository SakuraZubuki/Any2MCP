import { createHash } from 'node:crypto'
import { z } from 'zod'

export const languages = ['json', 'css', 'html'] as const
export type Language = (typeof languages)[number]
export const operations = ['format', 'symbols', 'folds'] as const
export type Operation = (typeof operations)[number]
export const methods = {
  format: ['documentFormattingProvider', 'textDocument/formatting'],
  symbols: ['documentSymbolProvider', 'textDocument/documentSymbol'],
  folds: ['foldingRangeProvider', 'textDocument/foldingRange'],
} as const
export const hash = (v: string | Buffer) => createHash('sha256').update(v).digest('hex')
export const version = '1.151.0'
// Approve exact bundled modules only. Installation paths and launch options are not manifest fields.
export const profiles = {
  json: {
    serverVersion: '1.3.4',
    programDigest: '0024cb621d6664fc514ee42405aaeb41e9e28db3aa3b013cc69994b6e0c2a1dd',
  },
  css: {
    serverVersion: '10.0.0',
    programDigest: '7c15c2005d470be8d8445b1082ac792e150412e38e992cc94108791d91c973da',
  },
  html: {
    serverVersion: '10.0.0',
    programDigest: 'a1cec39b5d9759ed8df8af58e97f81f9f0f98de0df764344decd7edf847ae887',
  },
} as const
export const typescript = {
  version: '6.0.3',
  manifest: '9332e97c30d3e53ed54910b89207ed657fb444066484df6e5b6965bf130865e9',
  module: '569177652966bd528c319171c7dd22860dbf72bde116cbc4f644f1d02bb12e39',
} as const
export const uri = (language: Language) => 'untitled:/sample.' + language
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const textField = z.strictObject({
  name: z.literal('text'),
  min: z.literal(1),
  max: z.literal(4096),
})
export const lspContract = z
  .strictObject({
    provider: z.literal('lsp'),
    language: z.enum(languages),
    operation: z.enum(operations),
    version: z.literal(version),
    serverVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
    programDigest: digest,
    witnessDigest: digest,
    inputs: z.tuple([textField]),
    outputs: z.tuple([textField.extend({ name: z.enum(['text', 'result']) })]),
  })
  .refine(
    (c) =>
      c.serverVersion === profiles[c.language].serverVersion &&
      c.programDigest === profiles[c.language].programDigest &&
      c.outputs[0].name === (c.operation === 'format' ? 'text' : 'result'),
  )
export type LspContract = z.infer<typeof lspContract>
export const address = (language: Language, operation: Operation) => ({
  name: 'lsp_' + language + '_' + operation,
  path: '/' + language + '/' + operation,
})

export function isLspIdentity(name: string, path: string, c: LspContract) {
  if (!lspContract.safeParse(c).success) return false
  const id = address(c.language, c.operation)
  return name === id.name && path === id.path
}
export function describeOperation(c: Pick<LspContract, 'language' | 'operation'>) {
  const description = {
    format: 'Format a document with two-space indentation and return text.',
    symbols:
      'Return document symbols as a JSON string with names, numeric kinds and zero-based positions.',
    folds: 'Return folding ranges as a JSON string with inclusive zero-based lines.',
  }
  const grammar = {
    json: 'JSON object or array without schemas or external references',
    css: 'simple CSS rules without imports, functions or URLs',
    html: 'balanced basic HTML tags without attributes or embedded languages',
  }
  return description[c.operation] + ' Use ' + grammar[c.language] + '.'
}
export function describeLsp(c: LspContract) {
  return (
    describeOperation(c) +
    ' This uses the verified VS Code ' +
    c.language +
    ' language server in memory.'
  )
}
