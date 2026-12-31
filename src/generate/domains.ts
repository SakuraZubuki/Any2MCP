import type { Contract } from '../capability.js'
import { accepts } from '../rpc/binding.js'
import { calcDecimal } from '../calc/catalog.js'
import { decimal } from '../units/engine.js'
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
    case 'calc':
      return (_, v) => calcDecimal.safeParse(v).success
    case 'units':
      return (_, v) => decimal.safeParse(v).success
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
