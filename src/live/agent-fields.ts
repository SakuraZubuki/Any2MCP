import { record } from './agent-model.js'

// Only bind literal assignments to named integer parameters. Translations
// help match a user request to a schema, never infer a new tool or operation.
const translations = new Map([
  ['red', '红色'],
  ['green', '绿色'],
  ['blue', '蓝色'],
  ['hue', '色相'],
  ['saturation', '饱和度'],
  ['value', '明度'],
  ['width', '宽度'],
  ['height', '高度'],
  ['length', '长度'],
  ['quantity', '数量'],
])

export function namedIntegers(
  goal: string,
  name: string,
  input: {
    properties?: Record<string, unknown>
    required?: string[]
  },
) {
  const { properties, required } = input
  if (
    !/^(?:first_|second_)?desktop_form_/.test(name) ||
    !properties ||
    !required ||
    required.length < 2 ||
    required.length > 3 ||
    Object.keys(properties).length !== required.length ||
    new Set(required).size !== required.length ||
    goal.match(/[0-9]+/g)?.length !== required.length ||
    /(?<!分)别|不要|不许|禁止|无需|不用|交换|对调|互换|\b(?:not|avoid|never|don't|without|swap|instead)\b/iu.test(
      goal,
    )
  )
    return

  const entries: [string, { enum: string[] }][] = []
  for (const key of required) {
    const schema = properties[key]
    if (
      !/^[a-z][a-z_]{0,62}$/.test(key) ||
      !Object.hasOwn(properties, key) ||
      !record(schema) ||
      schema.type !== 'string' ||
      schema.enum !== undefined ||
      schema.const !== undefined ||
      typeof schema.description !== 'string' ||
      !/^Integer string within -?\d+ to -?\d+$/.test(schema.description)
    )
      return
    const translated = translations.get(key)
    const label = '(?:\\b' + key + '\\b' + (translated ? '|' + translated : '') + ')'
    const labels = [...goal.matchAll(new RegExp(label, 'giu'))]
    if (labels.length !== 1) return
    const match = goal
      .slice(labels[0]!.index! + labels[0]![0].length)
      .match(
        /^\s*(?:[:：=]|设为|为|是|is\b|to\b)?\s*(0|-?[1-9][0-9]{0,15})(?=$|[\s，,。;；、)）]|\.(?!\d)|[\p{Script=Han}])/iu,
      )
    if (!match || !Number.isSafeInteger(Number(match[1]))) return
    // The same literal is enforced by both the local model grammar and
    // the original validator, including its range and pattern constraints.
    entries.push([key, { ...schema, enum: [match[1]!] }])
  }
  return Object.fromEntries(entries)
}
