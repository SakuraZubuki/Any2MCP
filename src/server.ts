import { VERSION } from './version.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { type Browser } from 'playwright-core'
import { z } from 'zod'
import { loadTools, strings, type Capability } from './capability.js'
import { authorizedTools, isWrite, type Policy } from './catalog.js'
export type { Policy } from './catalog.js'
import { resolveGrants } from './grants.js'
import { runCalc, describeCalc } from './calc/index.js'
import { runUnits, describeUnits } from './units/index.js'
import { runIcu, describeIcu } from './icu/index.js'
import { runLsp, describeLsp } from './lsp/index.js'
import { runPeer, describePeer, type PeerSource } from './peer/index.js'
import { runSheet, type SheetSource } from './sheet/index.js'
import { runJsdoc } from './jsdoc/index.js'
import type { JsdocSource } from './jsdoc/engine.js'
import { runPython, describePython, type PythonSource } from './python/index.js'
import { runRaster, describeRaster } from './raster/index.js'
import type { Collection } from './raster/collection.js'
import { runWasm, describeWasm, type WasmSource } from './wasm/index.js'
import { runRpc, describeRpc } from './rpc/index.js'
import { describeDataset, runDataset, type DatasetSource } from './dataset/index.js'
import { type Binding } from './filter/profile.js'
import { runFilter } from './filter/index.js'
import { runNative, describeNative, type NativeSource } from './native/index.js'
import { describeVim, runVim } from './vim/index.js'
import { describeEditor, runEditor } from './editor/index.js'
import { describeGraphql, runGraphql } from './graphql/index.js'
import { runWizard } from './wizard/index.js'
import { describeWidget, runWidget } from './widget/index.js'
import { describeSpec, runSpec } from './spec/index.js'
import { describeJson, runJson } from './json/index.js'
import { describeSearch, runSearch } from './search/index.js'
import { describeTable, runTable } from './table/index.js'
import { describeHelp, runHelp } from './help/index.js'
import { ExecutionFailure, launch, submit } from './browser.js'
import { journalWrite, requestField } from './journal.js'
import { teamRuntime } from './team/index.js'
import { checkPin, catalogPin } from './team/contract.js'
import { describeJourney, runJourney } from './journey/index.js'
import { describeOffice, runOffice } from './office/index.js'
import { replayFlow } from './flow.js'
import { describePack, runPack } from './toolpacks/index.js'
import { describeDesktop, runDesktop } from './desktop/index.js'
import { createReadbackRuntime } from './readback/index.js'
import type { StepObserver } from './workflows/index.js'
import { compose } from './workflows/serve.js'
import { convert } from './pandoc.js'
import { readApi } from './openapi.js'

type Arguments = Record<string, string>
type Writer = (tool: Capability, args: Arguments) => Promise<{ confirmed: string }>

// Bind each reviewed declaration to a local implementation. The MCP layer is provider-agnostic.
function bind(
  tool: Capability,
  write: Writer,
  filters: ReadonlyMap<string, Binding>,
  native: ReadonlyMap<string, NativeSource>,
  datasets: ReadonlyMap<string, DatasetSource>,
  wasm: ReadonlyMap<string, WasmSource>,
  peers: ReadonlyMap<string, PeerSource>,
  images: ReadonlyMap<string, Collection>,
  python: ReadonlyMap<string, PythonSource>,
  jsdoc: ReadonlyMap<string, JsdocSource>,
  sheet: ReadonlyMap<string, SheetSource>,
) {
  const spec = tool.contract
  switch (spec.provider) {
    case 'calc':
      return {
        description: describeCalc(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runCalc(spec, input),
        failure:
          'CALC_FAILED: check the approved installation, numeric range and formula verification.',
      }
    case 'units':
      return {
        description: describeUnits(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runUnits(spec, input),
        failure: 'UNITS_FAILED: check the installed unit definitions and amount.',
      }
    case 'icu':
      return {
        description: describeIcu(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runIcu(spec, input),
        failure: 'ICU_FAILED: check the installed transforms and input.',
      }
    case 'lsp':
      return {
        description: describeLsp(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runLsp(spec, input),
        failure:
          'LSP_FAILED: check the language server, negotiated feature and supported document.',
      }
    case 'peer':
      return {
        description: describePeer(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runPeer(spec, input, peers),
        failure: 'PEER_FAILED: check the approved local server, schema and result.',
      }
    case 'rpc':
      return {
        description: describeRpc(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runRpc(tool.origin + tool.path, spec, input),
        failure: 'RPC_FAILED: check the approved method, endpoint and result contract.',
      }
    case 'sheet':
      return {
        description:
          'Recalculate integer input columns ' +
          spec.inputColumns.join(', ') +
          ' and read ' +
          spec.outputColumns.join(', ') +
          ' with local LibreOffice Calc. Use whole numbers between -999999 and 999999.',
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runSheet(spec, input, sheet),
        failure: 'SHEET_FAILED: verify the approved workbook, installation and arithmetic.',
      }
    case 'jsdoc':
      return {
        description: `Run reviewed ${spec.method}(${spec.types.join(', ')}) returning ${spec.result}. Verified ${spec.training} documented calls and ${spec.heldOut} independent checks.`,
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runJsdoc(spec, input, jsdoc),
        failure: 'JSDOC_FAILED: check the approved module version and argument types.',
      }
    case 'python':
      return {
        description: describePython(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runPython(spec, input, python),
        failure:
          'PYTHON_FAILED: check the approved source, interpreter, input types and result schema.',
      }
    case 'raster':
      return {
        description: describeRaster(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runRaster(spec, input, images),
        failure: 'RASTER_FAILED: check the approved PNG collection, reader versions and image ID.',
      }
    case 'wasm':
      return {
        description: describeWasm(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runWasm(spec, input, wasm),
        failure: 'WASM_FAILED: check the reviewed local module and numeric inputs.',
      }
    case 'dataset':
      return {
        description: describeDataset(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runDataset(spec, input, datasets),
        failure: 'DATASET_FAILED: check the approved file, column contract and key.',
      }
    case 'filter':
      return {
        description:
          'Transform text with the demonstrated ' +
          spec.program +
          ' profile, verified on ' +
          (spec.training + spec.heldOut) +
          ' examples.',
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runFilter(filters.get(spec.profileDigest), spec, input),
        failure: 'FILTER_FAILED: check the approved program, options, help and text input.',
      }
    case 'native':
      return {
        description: describeNative(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runNative(spec, input, native),
        failure: 'NATIVE_FAILED: check the approved Swift source and panel.',
      }
    case 'vim':
      return {
        description: describeVim(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runVim(spec, input),
        failure: 'VIM_FAILED: check the approved installation and plaintext.',
      }
    case 'editor':
      return {
        description: describeEditor(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runEditor(spec, input),
        failure: 'EDITOR_FAILED: check the approved installation and plaintext.',
      }
    case 'graphql':
      return {
        description: describeGraphql(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runGraphql(tool.origin + tool.path, spec, input),
        failure: 'GRAPHQL_FAILED: check the approved query and local response.',
      }
    case 'wizard':
      return {
        description: `Replay a verified ${spec.steps.length}-step local calculation, checked on ${spec.heldOut} held-out inputs.`,
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runWizard(tool.origin, tool.path, spec, input),
        failure: 'WIZARD_FAILED: check the approved document, steps and input.',
      }
    case 'widget':
      return {
        description: describeWidget(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runWidget(tool.origin, tool.path, spec, input),
        failure: 'WIDGET_FAILED: check the approved document, controls and input.',
      }
    case 'spec':
      return {
        description: describeSpec(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runSpec(tool.origin, spec, input),
        failure: 'SPEC_FAILED: check the declared GET arguments or response.',
      }
    case 'json':
      return {
        description: describeJson(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runJson(tool.origin + tool.path, spec, input),
        failure: 'JSON_FAILED: check the local response and field mapping.',
      }
    case 'search':
      return {
        description: describeSearch(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runSearch(tool.origin, tool.path, spec, input),
        failure: 'SEARCH_FAILED: unable to verify the GET form or results table.',
      }
    case 'table':
      return {
        description: describeTable(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runTable(tool.origin, tool.path, spec, input),
        failure: 'TABLE_FAILED: unable to verify the visible table.',
      }
    case 'help':
      return {
        description: describeHelp(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runHelp(spec, input),
        failure: 'HELP_FAILED: check JSON input, help recipe and installed program.',
      }
    case 'pack':
      return {
        description: describePack(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runPack(spec, input),
        failure: 'PACK_FAILED: check recipe input and installed program.',
      }
    case 'desktop':
      return {
        description: describeDesktop(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runDesktop(spec, input),
        failure: 'DESKTOP_FAILED: check application version and availability.',
      }
    case 'pandoc':
      return {
        description: 'Convert ' + spec.from + ' to plain text with local Pandoc.',
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => convert(spec, input.text!),
        failure: 'CONVERSION_FAILED: check Pandoc version and input.',
      }
    case 'openapi':
      return {
        description:
          'Read ' + tool.path + ' on ' + tool.origin + ' and check the documented JSON response.',
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => readApi(tool, input),
        failure: 'READ_FAILED: GET did not return the documented response.',
      }
    case 'flow':
      return {
        description:
          'Run ' +
          spec.steps.length +
          ' demonstrated steps on ' +
          tool.origin +
          ' and verify ' +
          spec.result.match +
          '. Do not repeat an uncertain action.',
        outputSchema: z.strictObject({ confirmed: z.string() }),
        execute: (input: Arguments) => write(tool, input),
        failure: 'PRECONDITION_FAILED: unable to prepare browser.',
      }
    case 'office':
      return {
        description: describeOffice(spec),
        outputSchema: strings(spec.outputs),
        execute: (input: Arguments) => runOffice(spec, input),
        failure: 'OFFICE_FAILED: check the local LibreOffice installation and input.',
      }
    case 'journey':
      return {
        description: describeJourney(spec),
        outputSchema: z.strictObject({ confirmed: z.string() }),
        execute: (input: Arguments) => write(tool, input),
        failure: 'PRECONDITION_FAILED: unable to prepare browser.',
      }
    case 'form':
      return {
        description:
          'Submit ' +
          tool.name +
          ' on ' +
          tool.origin +
          '. Check visible confirmation against ' +
          spec.match +
          '. Do not repeat ambiguous writes.',
        outputSchema: z.strictObject({ confirmed: z.string() }),
        execute: (input: Arguments) => write(tool, input),
        failure: 'PRECONDITION_FAILED: unable to prepare browser.',
      }
  }
}

export function createServer(
  tools: Capability[],
  policy: Policy,
  filters: ReadonlyMap<string, Binding> = new Map(),
  native: ReadonlyMap<string, NativeSource> = new Map(),
  datasets: ReadonlyMap<string, DatasetSource> = new Map(),
  wasm: ReadonlyMap<string, WasmSource> = new Map(),
  peers: ReadonlyMap<string, PeerSource> = new Map(),
  images: ReadonlyMap<string, Collection> = new Map(),
  python: ReadonlyMap<string, PythonSource> = new Map(),
  jsdoc: ReadonlyMap<string, JsdocSource> = new Map(),
  sheet: ReadonlyMap<string, SheetSource> = new Map(),
) {
  const server = new McpServer({ name: 'any2mcp', version: VERSION })
  const enabled = authorizedTools(
    tools,
    policy,
    filters,
    native,
    datasets,
    wasm,
    peers,
    images,
    python,
    jsdoc,
    sheet,
  )
  const revision = catalogPin(enabled, policy.writeJournal)
  checkPin(policy.pin, revision)
  let shared: Promise<Browser> | undefined
  let busy = false
  let count = 0
  const stop = async () => {
    await shared?.then((b) => b.close()).catch(() => {})
  }
  for (const tool of enabled) {
    const contract = tool.contract
    const read = !isWrite(tool)
    const { description, outputSchema, execute, failure } = bind(
      tool,
      write,
      filters,
      native,
      datasets,
      wasm,
      peers,
      images,
      python,
      jsdoc,
      sheet,
    )
    const journal = read ? undefined : policy.writeJournal
    if (
      journal !== undefined &&
      (!journal.trim() || contract.inputs.some((f) => f.name === requestField.name))
    )
      throw new Error('A write journal needs a directory and a free requestId field.')
    const inputSchema = strings(
      journal === undefined ? contract.inputs : [...contract.inputs, requestField],
    )
    server.registerTool(
      tool.name,
      {
        description:
          journal === undefined
            ? description
            : description +
              ' Use one unique requestId per intended action. Keep that ID on retry. prior_confirmation is historical.',
        inputSchema,
        outputSchema:
          journal === undefined
            ? outputSchema
            : z.strictObject({
                confirmed: z.string(),
                delivery: z.enum(['submitted', 'prior_confirmation']),
              }),
        _meta: {
          'any2mcp.dev/provider': contract.provider,
          'any2mcp.dev/fingerprint': tool.evidence.fingerprint,
        },
        annotations: {
          readOnlyHint: read,
          destructiveHint: !read,
          idempotentHint: read,
          openWorldHint: true,
        },
      },
      async (args) => {
        try {
          const input = inputSchema.parse(args)
          const data =
            journal === undefined
              ? await execute(input)
              : await journalWrite(journal, tool, input, (args) => write(tool, args))
          return {
            content: [{ type: 'text' as const, text: JSON.stringify(data) }],
            structuredContent: data,
          }
        } catch (e) {
          const text = e instanceof ExecutionFailure ? e.message : failure
          return { content: [{ type: 'text' as const, text }], isError: true }
        }
      },
    )
    count++
  }
  if (!count)
    throw new Error(
      'No tools authorized. Check the --allow-* arguments for the requested providers.',
    )
  async function write(tool: Capability, input: Record<string, string>) {
    if (busy)
      throw new ExecutionFailure('BUSY: a submission is in progress. No second action started.')
    busy = true
    try {
      shared ??= launch().catch((e) => {
        shared = undefined
        throw e
      })
      return await (
        tool.contract.provider === 'journey'
          ? runJourney
          : tool.contract.provider === 'flow'
            ? replayFlow
            : submit
      )(await shared, tool, input)
    } finally {
      busy = false
    }
  }
  return { server, stop, revision }
}

export async function runtimeFor(directory: string, policy: Policy, observer?: StepObserver) {
  if (policy.team !== undefined)
    return teamRuntime(directory, policy, policy.team, undefined, observer)
  if (policy.readback?.length && policy.workflow?.length)
    throw new Error('Choose either --readback or --workflow for the exposed tools.')
  const { filters, native, datasets, wasm, peers, images, python, jsdoc, sheet } =
    await resolveGrants(policy)
  const internal = createServer(
    await loadTools(directory),
    policy.workflow?.length ? { ...policy, pin: undefined } : policy,
    filters,
    native,
    datasets,
    wasm,
    peers,
    images,
    python,
    jsdoc,
    sheet,
  )
  if (policy.readback?.length) return createReadbackRuntime(internal, policy.readback)
  return policy.workflow?.length
    ? compose(internal, policy.workflow, policy.pin, observer)
    : internal
}

export async function serve(directory: string, policy: Policy) {
  const { server, stop } = await runtimeFor(directory, policy)
  const transport = new StdioServerTransport()
  process.stdin.once('end', () => {
    void server.close().finally(stop)
  })
  for (const sig of ['SIGINT', 'SIGTERM'] as const)
    process.once(sig, () => {
      void server.close().finally(stop)
    })
  await server.connect(transport)
}
