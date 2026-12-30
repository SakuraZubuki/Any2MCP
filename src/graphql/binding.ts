import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { Kind, OperationTypeNode, print, type DocumentNode, type FieldNode } from 'graphql'
import { z } from 'zod'
import { field, identifier, localOrigin, pathName } from '../primitives.js'
import { reserved } from '../spec/schema.js'

export const digest = (s: string) => createHash('sha256').update(s).digest('hex')
export function endpoint(url: string) {
  try {
    const { origin, pathname: path } = new URL(url)
    if (
      localOrigin.safeParse(origin).success &&
      pathName.safeParse(path).success &&
      (url === origin + path || url === origin)
    )
      return { origin, path }
  } catch {}
  throw new Error('GRAPHQL_INVALID_ENDPOINT')
}

export const key = identifier.refine(
  (name) =>
    !reserved(name) && !['introspection', 'mutation', 'subscription'].includes(name.toLowerCase()),
)
export const primitive = z.enum(['String', 'ID', 'Int', 'Float', 'Boolean'])
const choices = z
  .array(key)
  .min(1)
  .max(32)
  .refine((xs) => new Set(xs).size === xs.length)
const rule = z.union([
  z.strictObject({ kind: primitive }),
  z.strictObject({ kind: z.literal('enum'), name: key, choices }),
])
const leaf = z.strictObject({ keys: z.array(key).max(4), rule })
const columns = z.array(leaf).min(1).max(16)
const argument = z.strictObject({ name: key, type: key, fields: columns })
export type Rule = z.infer<typeof rule>
export type Leaf = z.infer<typeof leaf>
export type Argument = z.infer<typeof argument>
export type Binding = {
  operation: string
  parameters: Argument[]
  projection: Leaf[]
  list: boolean
}

const name = (value: string) => ({ kind: Kind.NAME, value }) as const
const variable = (value: string) => ({ kind: Kind.VARIABLE, name: name(value) }) as const
function selection(fields: Leaf[], depth: number): FieldNode[] {
  const result: FieldNode[] = []
  for (const part of new Set(fields.map((f) => f.keys[depth]))) {
    if (part === undefined) continue
    const children = selection(
      fields.filter((f) => f.keys[depth] === part),
      depth + 1,
    )
    result.push({
      kind: Kind.FIELD,
      name: name(part),
      ...(children.length
        ? { selectionSet: { kind: Kind.SELECTION_SET, selections: children } }
        : {}),
    })
  }
  return result
}

// The only executable document is synthesized from validated names. It always
// has one operation, one root field and variables in place of every argument.
export const operationName = 'Any2MCPRead'
export function queryDocument({ operation, parameters, projection }: Binding): DocumentNode {
  const fields = selection(projection, 0)
  return {
    kind: Kind.DOCUMENT,
    definitions: [
      {
        kind: Kind.OPERATION_DEFINITION,
        operation: OperationTypeNode.QUERY,
        name: name(operationName),
        variableDefinitions: parameters.map((p) => ({
          kind: Kind.VARIABLE_DEFINITION,
          variable: variable(p.name),
          type: { kind: Kind.NON_NULL_TYPE, type: { kind: Kind.NAMED_TYPE, name: name(p.type) } },
        })),
        selectionSet: {
          kind: Kind.SELECTION_SET,
          selections: [
            {
              kind: Kind.FIELD,
              name: name(operation),
              arguments: parameters.map((p) => ({
                kind: Kind.ARGUMENT,
                name: name(p.name),
                value: variable(p.name),
              })),
              ...(fields.length
                ? { selectionSet: { kind: Kind.SELECTION_SET, selections: fields } }
                : {}),
            },
          ],
        },
      },
    ],
  }
}

export const queryText = (binding: Binding) => print(queryDocument(binding))
export const alias = ({ keys }: Leaf) => keys.join('_') || 'value'
export const inputName = (p: Argument, leaf: Leaf) => [p.name, ...leaf.keys].join('_')
function asField(name: string, spec: Rule, shortcut = false) {
  const options =
    spec.kind === 'enum' ? spec.choices : spec.kind === 'Boolean' ? ['true', 'false'] : undefined
  const width = { String: 4096, ID: 256, Int: 11, Float: 32, Boolean: 5, enum: 63 }[spec.kind]
  return {
    name,
    min: shortcut || spec.kind === 'String' ? 0 : 1,
    max: width,
    ...(options && !shortcut ? { choices: options } : {}),
  }
}

export function publicFields({ parameters, projection, list }: Binding) {
  const inputs = parameters.flatMap((p) =>
    p.fields.map((leaf) => asField(inputName(p, leaf), leaf.rule)),
  )
  const outputs = [
    ...(list
      ? [
          { name: 'count', min: 1, max: 2 },
          { name: 'rows', min: 2, max: 4096 },
        ]
      : []),
    ...projection.map((leaf) => asField(alias(leaf), leaf.rule, list)),
  ]
  return { inputs, outputs }
}

const io = field.safeExtend({ choices: choices.optional() })
const sha = z.string().regex(/^[0-9a-f]{64}$/)
function tree(fields: Leaf[]) {
  return !fields.some((f, i) =>
    fields.some((other, j) => i !== j && f.keys.every((k, d) => other.keys[d] === k)),
  )
}
export const graphqlContract = z
  .strictObject({
    provider: z.literal('graphql'),
    endpoint: z
      .string()
      .max(300)
      .refine((url) => {
        try {
          const { origin, path } = endpoint(url)
          return url === origin + path
        } catch {
          return false
        }
      }),
    source: z.strictObject({ documentDigest: sha, queryDigest: sha }),
    operation: key.refine((s) => identifier.safeParse('graphql_' + s).success),
    parameters: z.array(argument).max(16),
    projection: columns,
    list: z.boolean(),
    inputs: z.array(io).max(16),
    outputs: z.array(io).min(1).max(16),
  })
  .refine((c) => {
    if (
      !tree(c.projection) ||
      new Set(c.parameters.map((p) => p.name)).size !== c.parameters.length
    )
      return false
    for (const p of c.parameters) {
      if (!p.fields.length || !tree(p.fields)) return false
      const first = p.fields[0]!
      if (
        !first.keys.length &&
        p.type !== (first.rule.kind === 'enum' ? first.rule.name : first.rule.kind)
      )
        return false
      if (first.keys.length && primitive.safeParse(p.type).success) return false
    }
    const { inputs, outputs } = publicFields(c)
    if (
      [inputs, outputs].some((fields) => new Set(fields.map((f) => f.name)).size !== fields.length)
    )
      return false
    return (
      isDeepStrictEqual(c.inputs, inputs) &&
      isDeepStrictEqual(c.outputs, outputs) &&
      c.source.queryDigest === digest(queryText(c))
    )
  }, 'Invalid local GraphQL binding')
export type GraphqlContract = z.infer<typeof graphqlContract>
export function isGraphqlIdentity(name: string, c: GraphqlContract) {
  return name === 'graphql_' + c.operation && graphqlContract.safeParse(c).success
}
