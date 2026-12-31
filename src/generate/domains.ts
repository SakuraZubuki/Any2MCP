import { catalog } from '../toolpacks/catalog.js'
import type { Contract } from '../capability.js'
import { accepts } from '../rpc/binding.js'
import { calcDecimal } from '../calc/catalog.js'
import { decimal } from '../units/engine.js'
import { operand, result } from '../sheet/formula.js'
import { decode } from '../jsdoc/contract.js'
import { accepts as pythonAccepts } from '../python/contract.js'
import { digest } from '../raster/collection.js'
import { wasmInteger } from '../wasm/index.js'
import { wizardText } from '../wizard/contract.js'
import { widgetText } from '../widget/index.js'

type Domain = (key: string, value: string) => boolean

// Only reject values the pinned local executor itself rejects, using the
// same pure validators. No pattern from an external manifest is evaluated.
// Other providers still use their MCP schema and the live call.
export function inputDomain(contract: Contract): Domain | undefined {
  switch (contract.provider) {
    case 'sheet':
      return (_, v) => operand.safeParse(v).success
    case 'calc':
      return (_, v) => calcDecimal.safeParse(v).success
    case 'units':
      return (_, v) => decimal.safeParse(v).success
    case 'jsdoc':
      return (key, v) =>
        contract.inputs.some(
          (p, i) => p.name === key && decode(contract.types[i]!, v) !== undefined,
        )
    case 'python':
      return (key, v) =>
        contract.parameters.some((p) => p.alias === key && pythonAccepts(p.type, v))
    case 'raster': {
      const ids = new Set(contract.members.map((m) => m.key))
      return (key, v) => key === 'image' && ids.has(digest(v))
    }
    case 'wasm':
      return (_, v) => wasmInteger.safeParse(v).success
    case 'wizard':
      return (_, v) => wizardText.safeParse(v).success
    case 'widget':
      return (_, v) => widgetText.safeParse(v).success
    case 'rpc':
      return (key, v) => {
        const field = contract.inputs.find((f) => f.name === key)
        return !!field && accepts(field, v, true)
      }
    default:
      return undefined
  }
}

// Necessary conditions on *successful* replies, derived only from the
// validators that also check live results. Unknown output domains stay open.
// These tests may disqualify a wire. They may never synthesize its output.
export function outputDomain(contract: Contract): ((value: string) => boolean) | undefined {
  switch (contract.provider) {
    case 'sheet':
      return (s) => result.safeParse(s).success
    case 'jsdoc':
      return (s) => decode(contract.result, s) !== undefined
    case 'pack': {
      const recipe = catalog
        .find((p) => p.pack === contract.pack)
        ?.recipes.find((r) => r.operation === contract.operation)
      switch (recipe?.result) {
        case 'records':
          return (s) => s === '' || s.endsWith('\n')
        case 'wrap':
          return (s) => s.endsWith('\n')
        case 'count':
        case 'codepoints':
          return (s) => /^\d+$/.test(s)
      }
    }
  }
}
