// Ephemeral links over approved read-only inputs. Values and candidate keys
// must never enter the report or the generated tool manifest.
export type Position = {
  key: string | number
  column: string | number
  operation?: string
  table?: number
  schema?: string
}
export type Relation = {
  position: Position
  read: (key: string) => string | undefined
  keys: () => Iterable<string>
}
