import { z } from 'zod'
import { field, identifier } from '../primitives.js'
import { reserved } from '../spec/schema.js'

export class PeerError extends Error {
  constructor(code: string) {
    super('PEER_' + code)
  }
}
export const safeName = identifier.refine((name) => {
  const word = name.replaceAll('_', '')
  return (
    !reserved(word) &&
    !/(?:username|passphrase|keypair|otp|signin|signup|private|command|cmd|script|shell|exec|process|eval|args|program|query|sql|template|regex|function|payload|endpoint|url|host|socket|network|proxy|http|request|header|fetch|file|path|folder|directory|upload|download|write|remove|delete|submit|install|create|register|send|mutate|destroy)/i.test(
      word,
    )
  )
})
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const serverPart = z
  .string()
  .min(1)
  .max(96)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.+-]*$/)
export const serverInfo = z.object({ name: serverPart, version: serverPart })
export const text = z
  .string()
  .max(4096)
  .refine((s) => /^[\p{L}\p{M}\p{N} _%+,()-]*$/u.test(s) || /^-?\d+\.\d+$/.test(s))
const choices = z
  .array(text.min(1).max(64))
  .min(1)
  .max(32)
  .refine((v) => new Set(v).size === v.length)
export const parameter = field.safeExtend({ name: safeName, choices: choices.optional() })
export type Parameter = z.infer<typeof parameter>
export const fields = z
  .array(parameter)
  .min(1)
  .max(16)
  .refine(
    (values) =>
      new Set(values.map((v) => v.name)).size === values.length &&
      values.every(
        (v) => !v.choices || v.choices.every((s) => [...s].length >= v.min && s.length <= v.max),
      ),
  )
export const peerContract = z.strictObject({
  provider: z.literal('peer'),
  name: safeName,
  operation: safeName,
  sourceDigest: digest,
  server: serverInfo.strict(),
  schemaDigest: digest,
  training: z.int().min(2).max(11),
  heldOut: z.literal(1),
  inputs: fields,
  outputs: fields,
})
export type PeerContract = z.infer<typeof peerContract>
export function isPeerIdentity(name: string, path: string, c: PeerContract) {
  return peerContract.safeParse(c).success && name === c.name && path === '/' + name
}
export function describePeer(c: PeerContract) {
  return (
    'Run the approved read-only local MCP tool ' +
    c.operation +
    ' on ' +
    c.server.name +
    ' ' +
    c.server.version +
    ' using the reviewed string fields.'
  )
}
export function validate(raw: unknown, spec: Parameter[], error: string): Record<string, string> {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    Object.keys(raw).length !== spec.length
  )
    throw new PeerError(error)
  const result: Record<string, string> = {}
  for (const f of spec) {
    const value = (raw as Record<string, unknown>)[f.name]
    if (
      !Object.hasOwn(raw, f.name) ||
      typeof value !== 'string' ||
      !text.safeParse(value).success ||
      [...value].length < f.min ||
      value.length > f.max ||
      (f.choices && !f.choices.includes(value))
    )
      throw new PeerError(error)
    result[f.name] = value
  }
  return result
}
