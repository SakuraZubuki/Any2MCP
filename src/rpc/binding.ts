import { z } from 'zod'
import { field, identifier, localOrigin, pathName } from '../primitives.js'
import { reserved } from '../spec/schema.js'

// Reject common control and secret names conservatively. These checks
// supplement the operation allowlist and the independent owner review.
function restricted(name: string) {
  const word = name.replace(/[_-]/g, '')
  return (
    reserved(word) ||
    /(?:username|password|passphrase|apikey|keypair|otp|signin|signout|register|credentials|ssh|proxy|webhook|callback|endpoint|server|headers?|request|payload|uri|url|host|port|socket|network|http|file|path|folder|directory|script|shell|command|cmd|argv|args|arguments|exec|eval|expr|formula|query|graphql|gql|sql|regex|selector|filter|template|method|operation|params|action|function|program|discover|prototype|constructor)/i.test(
      word,
    )
  )
}

function action(name: string) {
  return (
    /(?:create|write|set|update|insert|delete|remove|reset|erase|send|save|submit|add|edit|change|post|publish|mutate|modify|call|push|upload|download|run|install|start|stop|open|close|grant|revoke|dispatch|perform|load|fetch|import|export|refresh|sync|cache|admin|sudo|patch|append|replace|clear)/i.test(
      name.replace(/[_-]/g, ''),
    ) || /(?:^|[_-])put(?:$|[_-])|Put(?:$|[A-Z])/.test(name)
  )
}
export const key = identifier.refine((s) => !restricted(s))
export const methodName = key.refine(
  (name) =>
    /^(?:get|lookup|read|find|list|count|measure|format|convert|calculate|compute|describe|normalize)(?:_[a-zA-Z]|[A-Z])/.test(
      name,
    ) && !action(name),
)

export function endpoint(value: string) {
  try {
    const { origin, pathname: path } = new URL(value)
    if (
      localOrigin.safeParse(origin).success &&
      pathName.safeParse(path).success &&
      (value === origin + path || value === origin) &&
      !path
        .split('/')
        .some((part) => restricted(part) || (part.toLowerCase() !== 'openrpc' && action(part)))
    )
      return { origin, path }
  } catch {}
  throw new Error('RPC_INVALID_ENDPOINT')
}
export const version = z.string().regex(/^1\.[234]\.\d{1,3}$/)
const text = z
  .string()
  .max(4096)
  .refine((s) => Buffer.from(s).toString() === s && !/[\p{Cc}\p{Cf}]/u.test(s))
const choices = z
  .array(text.min(1).max(64))
  .min(1)
  .max(32)
  .refine((xs) => new Set(xs).size === xs.length)
const io = field.safeExtend({ name: key, choices: choices.optional() })
export type IO = z.infer<typeof io>

export function accepts(f: IO, s: unknown, input: boolean): s is string {
  if (
    !text.safeParse(s).success ||
    typeof s !== 'string' ||
    s.length > f.max ||
    [...s].length < f.min
  )
    return false
  if (input && (!/^[\p{L}\p{M}\p{N} _.-]+$/u.test(s) || s.trim() !== s || s.includes('..')))
    return false
  return !f.choices || f.choices.includes(s)
}
const fields = (input: boolean) =>
  z
    .array(io)
    .min(1)
    .max(16)
    .refine(
      (xs) =>
        new Set(xs.map((x) => x.name)).size === xs.length &&
        xs.every(
          (f) =>
            (!input || (f.min >= 1 && f.max <= 512)) &&
            (!f.choices || f.choices.every((s) => accepts(f, s, input))),
        ),
    )
export const rpcContract = z
  .strictObject({
    provider: z.literal('rpc'),
    operation: methodName,
    endpoint: z
      .string()
      .max(300)
      .refine((value) => {
        try {
          const { origin, path } = endpoint(value)
          return value === origin + path
        } catch {
          return false
        }
      }),
    source: z.strictObject({
      version,
      documentDigest: z.string().regex(/^[a-f0-9]{64}$/),
      methodIndex: z.int().min(0).max(255),
      readOnly: z.literal(true),
    }),
    paramStructure: z.enum(['by-name', 'by-position']),
    result: z.enum(['string', 'object']),
    inputs: fields(true),
    outputs: fields(false),
  })
  .refine((c) => c.result !== 'string' || c.outputs.length === 1)
export type RpcContract = z.infer<typeof rpcContract>
export function isRpcIdentity(name: string, path: string, c: RpcContract) {
  return (
    rpcContract.safeParse(c).success && name === c.operation && path === endpoint(c.endpoint).path
  )
}
