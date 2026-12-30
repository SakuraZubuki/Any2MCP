import {
  assertValidSchema,
  buildASTSchema,
  getNamedType,
  getNullableType,
  isEnumType,
  isObjectType,
  isInputObjectType,
  isScalarType,
  isListType,
  Kind,
  NoSchemaIntrospectionCustomRule,
  parse,
  print,
  specifiedRules,
  validate,
  type GraphQLField,
  type GraphQLSchema,
  type GraphQLType,
} from 'graphql'
import { z } from 'zod'
import { identifier } from '../primitives.js'
import {
  key,
  graphqlContract,
  primitive,
  digest,
  endpoint,
  publicFields,
  queryDocument,
  queryText,
  type Binding,
  type GraphqlContract,
  type Leaf,
} from './binding.js'

class Unsupported extends Error {}
function reject(code: string): never {
  throw new Unsupported(code)
}
type Annotation = { directives?: readonly unknown[] }
function publicNode(node: {
  astNode?: Annotation | null
  extensionASTNodes?: readonly Annotation[]
}) {
  if (node.astNode?.directives?.length || node.extensionASTNodes?.some((n) => n.directives?.length))
    reject('DIRECTIVE_NOT_SUPPORTED')
}
function checked(name: string) {
  if (!key.safeParse(name).success) reject('RESTRICTED_NAME')
  return name
}

type Operation = GraphQLField<unknown, unknown>
function layout(schema: GraphQLSchema, field: Operation): Binding {
  publicNode(schema)
  const roots = [schema.getQueryType(), schema.getMutationType(), schema.getSubscriptionType()]
  const root = schema.getQueryType()!
  publicNode(root)
  checked(root.name)
  publicNode(field)
  const operation = checked(field.name)
  if (!identifier.safeParse('graphql_' + operation).success) reject('NAME_LIMIT')
  let budget = 80
  function expand(
    raw: GraphQLType,
    mode: 'input' | 'output',
    keys: string[] = [],
    ancestors: string[] = [],
  ): Leaf[] {
    if (--budget < 0 || keys.length > 4) reject('PROJECTION_LIMIT')
    const type = getNullableType(raw)
    if (isListType(type)) reject('UNSUPPORTED_LIST')
    checked(type.name)
    publicNode(type)
    if (isScalarType(type)) {
      const kind = primitive.safeParse(type.name)
      if (!kind.success) reject('CUSTOM_SCALAR')
      return [{ keys, rule: { kind: kind.data } }]
    }
    if (isEnumType(type)) {
      const values = type.getValues()
      if (values.length > 32) reject('ENUM_LIMIT')
      const choices = values.map((v) => {
        publicNode(v)
        return checked(v.name)
      })
      return [{ keys, rule: { kind: 'enum', name: type.name, choices } }]
    }
    if (ancestors.includes(type.name) || roots.some((r) => type === r)) reject('RECURSIVE_TYPE')
    if (!(
      (mode === 'input' && isInputObjectType(type)) ||
      (mode === 'output' && isObjectType(type))
    ))
      reject('UNSUPPORTED_TYPE')
    const members = Object.values(type.getFields())
    if (members.length > 16) reject('PROJECTION_LIMIT')
    return members.flatMap((member) => {
      publicNode(member)
      if ('args' in member && member.args.length) reject('NESTED_ARGUMENTS')
      return expand(member.type, mode, [...keys, checked(member.name)], [...ancestors, type.name])
    })
  }
  if (field.args.length > 16) reject('ARGUMENT_LIMIT')
  const parameters = field.args.map((arg) => {
    publicNode(arg)
    return {
      name: checked(arg.name),
      type: getNamedType(arg.type).name,
      fields: expand(arg.type, 'input'),
    }
  })
  const type = getNullableType(field.type)
  const list = isListType(type)
  const projection = expand(list ? type.ofType : type, 'output')
  const result = { operation, parameters, projection, list }
  const { inputs, outputs } = publicFields(result)
  for (const fields of [inputs, outputs]) {
    if (fields.length > 16) reject('PROJECTION_LIMIT')
    if (new Set(fields.map((f) => f.name)).size !== fields.length) reject('AMBIGUOUS_MAPPING')
    if (fields.some((f) => !key.safeParse(f.name).success)) reject('RESTRICTED_NAME')
  }
  return result
}

function readSchema(sdl: string) {
  if (
    typeof sdl !== 'string' ||
    Buffer.byteLength(sdl) > 512 * 1024 ||
    Buffer.from(sdl).toString() !== sdl
  )
    throw new Error('GRAPHQL_INVALID_SDL')
  try {
    const document = parse(sdl, { noLocation: true, maxTokens: 12000 })
    if (
      document.definitions.some(
        (node) => node.kind === Kind.OPERATION_DEFINITION || node.kind === Kind.FRAGMENT_DEFINITION,
      )
    )
      throw new Error()
    const schema = buildASTSchema(document)
    assertValidSchema(schema)
    return { schema, documentDigest: digest(print(document)) }
  } catch {
    throw new Error('GRAPHQL_INVALID_SDL')
  }
}

type KindOfOperation = 'query' | 'mutation' | 'subscription'
type Decision = {
  kind: KindOfOperation
  operation?: string
  status: 'accepted' | 'rejected' | 'skipped'
  reason?: string
}
type Tool = { name: string; origin: string; path: string; contract: GraphqlContract }

export function importGraphql(sdl: string, url: string, operations: string[] = []) {
  const { origin, path } = endpoint(url)
  if (
    !z.array(identifier).max(256).safeParse(operations).success ||
    new Set(operations).size !== operations.length
  )
    throw new Error('GRAPHQL_INVALID_SELECTION')
  const { schema, documentDigest } = readSchema(sdl)
  const roots = [
    ['query', schema.getQueryType()],
    ['mutation', schema.getMutationType()],
    ['subscription', schema.getSubscriptionType()],
  ] as const
  const entries = roots.flatMap(([kind, root]) =>
    Object.values(root?.getFields() ?? {}).map((field) => ({ kind, field })),
  )
  if (entries.length > 256) throw new Error('GRAPHQL_OPERATION_LIMIT')
  if (operations.some((name) => !entries.some((e) => e.field.name === name)))
    throw new Error('GRAPHQL_UNKNOWN_OPERATION')
  const tools: Tool[] = []
  const report = { summary: { accepted: 0, rejected: 0, skipped: 0 }, operations: [] as Decision[] }
  for (const { kind, field } of entries) {
    const decision: Decision = { kind, status: 'rejected' }
    if (key.safeParse(field.name).success) decision.operation = field.name
    if (operations.length && !operations.includes(field.name)) decision.status = 'skipped'
    else if (kind !== 'query') decision.reason = 'NOT_A_QUERY'
    else
      try {
        const binding = layout(schema, field)
        const errors = validate(schema, queryDocument(binding), [
          ...specifiedRules,
          NoSchemaIntrospectionCustomRule,
        ])
        if (errors.length) reject('QUERY_NOT_VALID')
        const contract = graphqlContract.parse({
          provider: 'graphql',
          endpoint: origin + path,
          source: { documentDigest, queryDigest: digest(queryText(binding)) },
          ...binding,
          ...publicFields(binding),
        })
        tools.push({ name: 'graphql_' + field.name, origin, path, contract })
        decision.status = 'accepted'
      } catch (error) {
        decision.reason = error instanceof Unsupported ? error.message : 'UNSUPPORTED_FIELD'
      }
    report.operations.push(decision)
    report.summary[decision.status]++
  }
  return { tools, report }
}
