#!/usr/bin/env node
import { appKitCommands } from './app-kit/index.js'
import { liveCommands } from './live/cli.js'
import { previewAdapt, adapt } from './adapt/index.js'
import { discover } from './discover/index.js'
import { previewDiscovery } from './discover/graph/flow.js'
import { exportProfiles } from './profiles.js'
import { serveTeacher, teacherConfig } from './trace/index.js'
import { teacherUI } from './trace/ui.js'
import { showWidget } from './show/index.js'
import { serveStudio, studioConfig } from './studio/index.js'
import { challenge } from './generate/challenge.js'
import { serveBatch } from './generate/gateway.js'
import { batchPin } from './generate/batch.js'
import { refresh } from './generate/refresh.js'
import { readLesson } from './generate/lesson.js'
import { generate, learn } from './generate/index.js'
import { readProject, projectSuite } from './generate/project.js'
import { draftTeam } from './team/contract.js'
import { teamRuntime } from './team/index.js'
import { discoverPeer, learnPeer } from './peer/index.js'
import { discoverLsp } from './lsp/index.js'
import { discoverCalc } from './calc/index.js'
import { discoverUnits } from './units/index.js'
import { discoverIcu } from './icu/index.js'
import { parseJson } from './strict-json.js'
import { inspectSheet, learnSheet } from './sheet/index.js'
import { inspectJsdoc, prepareJsdoc } from './jsdoc/index.js'
import { planKit } from './python/kit.js'
import { previewPython, preparePython, reviewedSource } from './python/index.js'
import { snapshot as imageCollection } from './raster/collection.js'
import { discoverReaders, learnImage } from './raster/index.js'
import { learnWasm } from './wasm/index.js'
import { importRpc } from './rpc/index.js'
import { learnDataset, learnDatasetExamples } from './dataset/index.js'
import { learnNative } from './native/index.js'
import { learnVim } from './vim/index.js'
import { learnEditor } from './editor/index.js'
import { importGraphql } from './graphql/index.js'
import { discoverWizard } from './wizard/index.js'
import { discoverWidget } from './widget/index.js'
import { importSpec, importSpecLookup, learnSpecExamples } from './spec/index.js'
import { learnJson } from './json/index.js'
import { discoverJourney } from './journey/index.js'
import { discoverOffice } from './office/index.js'
import { repairTools } from './repair/index.js'
import { VERSION } from './version.js'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Command } from 'commander'
import { lstat, readFile, realpath, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { suggestWorkflow } from './workflows/suggest.js'
import { verifySuite } from './verification/index.js'
import { receipt } from './journal.js'
import { learnKit } from './kit.js'
import { synthesize } from './synthesis/index.js'
import { discoverSearch } from './search/index.js'
import { resolveGrants } from './grants.js'
import { catalog } from './catalog.js'
import { draftFilter } from './filter/draft.js'
import { learnFilter } from './filter/index.js'
import { discoverSite } from './site/index.js'
import { discoverTable, learnTableExamples } from './table/index.js'
import { discoverHelp } from './help/index.js'
import { compareTools, promoteTools } from './maintenance/index.js'
import { fromRea } from './rea/index.js'
import { planWorkflow, runWorkflow } from './workflows/index.js'
import { discoverPacks } from './toolpacks/index.js'
import { discoverDesktop } from './desktop/index.js'
import {
  learned,
  capability,
  loadTools,
  saveTool,
  fromLocalTool,
  ensureVacant,
  type Capability,
} from './capability.js'
import { fromOpenAPI } from './openapi.js'
import { discoverPandoc } from './pandoc.js'
import { teachFlow } from './flow.js'
import { launch, teach } from './browser.js'
import { runtimeFor, serve } from './server.js'
import { call, pipe, withClient, transportOptions } from './client.js'

const program = new Command()
  .name('any2mcp')
  .version(VERSION)
  .description('Learn, inspect and operate local software capabilities over MCP.')
program.command(
  'connect <app-or-entry>',
  'Generate and review an MCP service interactively. Use --auto for desktop discovery.',
  { executableFile: fileURLToPath(new URL('../examples/live/connect.mjs', import.meta.url)) },
)
liveCommands(program)
appKitCommands(program)
const cmd = (name: string) =>
  program.command(name).option('--tools <directory>', 'manifest directory', '.any2mcp')
const add = (item: string, prior: string[]) => [...prior, item]
const adaptation = (name: string) =>
  program
    .command(name + ' <lesson>')
    .requiredOption(
      '--source <id=location>',
      'approved local file or loopback page (repeatable)',
      add,
      [],
    )
    .option(
      '--candidate <id.method>',
      'approved Python or documented JavaScript function (repeatable)',
      add,
      [],
    )
    .option('--confirm-read', 'read the named anonymous loopback pages')
    .option(
      '--previous <adapt.json>',
      'require the same demonstrations and compare a previous receipt',
    )
adaptation('preview-adapt')
  .description('Identify source types and review evidence without running supplied programs.')
  .action(async (file, o) => {
    console.log(JSON.stringify(await previewAdapt(file, o), null, 2))
  })
adaptation('adapt')
  .description('Learn the reviewed sources, compose a task and publish a verified MCP bundle.')
  .requiredOption('--pin <digest>', 'review pin returned by preview-adapt')
  .requiredOption('--out <directory>', 'new output directory')
  .option('--confirm-samples', 'run the examples through approved sources and verify over MCP')
  .option('--confirm-run', 'run the reviewed local computations or interactive pages')
  .action(async (file, o) => {
    console.log(JSON.stringify(await adapt(file, o), null, 2))
  })
async function reviewedExamples(file: string) {
  const info = await lstat(file)
  if (!info.isFile() || info.size > 512 * 1024) throw new Error('INVALID_EXAMPLES_FILE')
  try {
    return parseJson(await readFile(file))
  } catch {
    throw new Error('INVALID_EXAMPLES_FILE')
  }
}
const runtime = (name: string) =>
  cmd(name)
    .option(
      '--write-journal <directory>',
      'require requestId on web writes and remember confirmed or uncertain attempts',
    )
    .option(
      '--allow-filter <profile>',
      'grant a reviewed local text filter profile (repeatable)',
      add,
      [],
    )
    .option(
      '--allow-rpc <name>',
      'grant an explicitly approved RPC tool, also requiring its --allow-origin (repeatable)',
      add,
      [],
    )
    .option('--allow-calc', 'enable verified fixed arithmetic in isolated LibreOffice Calc')
    .option('--allow-units', 'enable tested fixed system unit conversions')
    .option('--allow-icu', 'enable reviewed ICU transforms with verified identifiers')
    .option(
      '--allow-lsp <language>',
      'enable the verified local editor language server for this language (repeatable)',
      add,
      [],
    )
    .option(
      '--allow-peer <file>',
      'approve a trusted self-contained local MCP service entry (repeatable)',
      add,
      [],
    )
    .option(
      '--allow-peer-tool <name>',
      'approve one learned local peer tool name (requires its --allow-peer)',
      add,
      [],
    )
    .option(
      '--allow-python <module>',
      'approve a reviewed Python file or selected stdlib module (repeatable)',
      add,
      [],
    )
    .option('--allow-function <name>', 'allow one reviewed Python tool alias (repeatable)', add, [])
    .option(
      '--allow-images <file>',
      'approve one reviewed PNG collection manifest (repeatable)',
      add,
      [],
    )
    .option('--allow-reader <name>', 'approve one native image reader (repeatable)', add, [])
    .option(
      '--allow-jsdoc <file>',
      'approve a reviewed single-file CommonJS library (repeatable)',
      add,
      [],
    )
    .option(
      '--allow-sheet <file>',
      'approve one reviewed XLSX template for Calc (repeatable)',
      add,
      [],
    )
    .option(
      '--allow-sheet-tool <name>',
      'approve one learned spreadsheet tool (repeatable)',
      add,
      [],
    )
    .option('--allow-export <method>', 'allow a reviewed JS export (repeatable)', add, [])
    .option('--allow-wasm <file>', 'approve one reviewed pure numeric module (repeatable)', add, [])
    .option('--allow-dataset <file>', 'grant one reviewed data snapshot (repeatable)', add, [])
    .option('--allow-native <file>', 'approve this reviewed Swift test panel (repeatable)', add, [])
    .option('--only <name>', 'narrow access to these underlying tools (repeatable)', add, [])
    .option(
      '--allow-help <program>',
      'grant verified help actions for one program (repeatable)',
      add,
      [],
    )
    .option(
      '--readback <file>',
      'expose only operations checked by an independent reader (repeatable)',
      add,
      [],
    )
    .option('--workflow <file>', 'expose only these workflows as MCP tools (repeatable)', add, [])
    .option('--allow-pack <pack>', 'grant a verified local program (repeatable)', add, [])
    .option('--allow-desktop <app>', 'grant an exact desktop application ID (repeatable)', add, [])
    .option('--team <file>', 'publish only this role-separated workflow')
    .option('--pin <digest>', 'require this reviewed team, workflow or base catalog revision')
    .option('--allow-vim', 'run a verified text operation with system Vim')
    .option('--allow-editor', 'run approved transformations in dedicated VS Code test instances')
    .option('--allow-office', 'enable verified local LibreOffice conversions and statistics')
    .option('--allow-pandoc', 'enable the local Pandoc text provider')
    .option('--allow-origin <origin>', 'allow one exact loopback origin (repeatable)', add, [])
    .option('--allow-write <name>', 'enable one learned write tool (repeatable)', add, [])
async function install(dir: string, tools: Capability[]) {
  await Promise.all(tools.map((t) => ensureVacant(dir, t.name)))
  const files = []
  for (const tool of tools) files.push(await saveTool(dir, tool))
  return files
}
program
  .command('receipt <requestId>')
  .description(
    'Read the status of one local request without starting a browser or invoking a tool.',
  )
  .requiredOption('--write-journal <directory>')
  .action(async (requestId, o) =>
    console.log(JSON.stringify(await receipt(o.writeJournal, requestId))),
  )
program
  .command('learn-kit')
  .description(
    'Verify installed CLI recipes, JSON help and Pandoc. Write a fresh catalog without grants.',
  )
  .requiredOption('--out <directory>', 'new manifest directory')
  .option('--with-office', 'also verify local Writer and Calc through temporary profiles')
  .option('--with-calc', 'also verify fixed LibreOffice Calc calculations')
  .option('--with-units', 'also verify local unit conversions with reference values')
  .option('--with-icu', 'also discover and verify installed ICU transforms')
  .option('--with-lsp', 'also run trusted built-in VS Code language servers on synthetic documents')
  .action(async (o) => console.log(JSON.stringify(await learnKit(o.out, o.withOffice, o), null, 2)))
cmd('discover-calc')
  .description('Verify local LibreOffice Calc operations with temporary numeric spreadsheets.')
  .action(async (o) => {
    const { tools, report } = await discoverCalc()
    const files = await install(
      o.tools,
      tools.map((t) => learned({ ...t, origin: 'cli:calc' })),
    )
    console.log(JSON.stringify({ report, files }, null, 2))
    if (!files.length) process.exitCode = 1
  })
cmd('discover-units')
  .description('Check fixed unit pairs against the local system utility and independent examples.')
  .action(async (o) => {
    const { tools, report } = await discoverUnits()
    const files = await install(
      o.tools,
      tools.map((t) => learned({ ...t, origin: 'cli:units' })),
    )
    console.log(JSON.stringify({ report, files }, null, 2))
    if (!files.length) process.exitCode = 1
  })
cmd('discover-icu')
  .description('Discover and verify installed ICU transliterations using built-in test cases.')
  .action(async (o) => {
    const { tools, report } = await discoverIcu()
    const files = await install(
      o.tools,
      tools.map((t) => learned({ ...t, origin: 'cli:icu' })),
    )
    console.log(JSON.stringify({ report, files }, null, 2))
    if (!files.length) process.exitCode = 1
  })
cmd('discover-lsp')
  .description('Negotiate local editor language server capabilities and verify each feature.')
  .requiredOption('--confirm-lsp', 'run trusted VS Code language services on synthetic documents')
  .action(async (o) => {
    const { tools, report } = await discoverLsp()
    const files = await install(
      o.tools,
      tools.map((t) => learned({ ...t, origin: 'editor:lsp' })),
    )
    console.log(JSON.stringify({ report, files }, null, 2))
    if (!files.length) process.exitCode = 1
  })
program
  .command('discover-peer <file>')
  .description('Inspect the typed tools of an approved local MCP service.')
  .requiredOption('--confirm-peer', 'start the reviewed local MCP service')
  .action(async (file) => console.log(JSON.stringify(await discoverPeer(file), null, 2)))
cmd('learn-peer <file>')
  .description('Verify a local peer operation against demonstrations and one independent example.')
  .requiredOption('--confirm-peer', 'approve this trusted local service and read-only operation')
  .requiredOption('--name <name>', 'local MCP tool name')
  .requiredOption('--operation <operation>', 'reviewed operation on the local service')
  .requiredOption('--examples <file>', 'input and output examples with a final held-out example')
  .action(async (file, o) => {
    await ensureVacant(o.tools, o.name)
    const info = await lstat(o.examples)
    if (!info.isFile() || info.size > 1024 * 1024) throw new Error('PEER_EXAMPLES')
    let examples: unknown
    try {
      examples = parseJson(await readFile(o.examples))
    } catch {
      throw new Error('PEER_EXAMPLES')
    }
    const spec = await learnPeer(file, o.operation, o.name, examples)
    const stored = await saveTool(o.tools, learned({ ...spec, origin: 'plugin:mcp' }))
    const { operation, sourceDigest, training, heldOut } = spec.contract
    console.log(
      JSON.stringify(
        { name: spec.name, operation, sourceDigest, training, heldOut, file: stored },
        null,
        2,
      ),
    )
  })
cmd('teach-journey <url>')
  .description('Teach a local form with a GET review page, one POST and a visible receipt.')
  .requiredOption('--name <name>')
  .requiredOption('--examples <file>', 'JSON array of 2 to 6 distinct examples')
  .requiredOption('--confirm-write', 'allow one real submission per teaching example')
  .action(async (url, o) => {
    await ensureVacant(o.tools, o.name)
    const examples = JSON.parse(await readFile(o.examples, 'utf8'))
    const spec = await discoverJourney(url, { examples })
    console.log(await saveTool(o.tools, learned({ name: o.name, ...spec })))
  })
cmd('learn-office')
  .description('Verify local LibreOffice filters with disposable profiles and sample data.')
  .action(async (o) => {
    const { tools, report } = await discoverOffice()
    const files = await install(o.tools, tools.map(fromLocalTool))
    console.log(JSON.stringify({ report, files }, null, 2))
    if (!files.length) process.exitCode = 1
  })
cmd('learn-search <url>')
  .description('Learn a cross-page local GET search from two queries and the visible result table.')
  .requiredOption('--name <name>')
  .requiredOption('--examples <file>', 'JSON array of two distinct sets of form inputs')
  .option('--form <label>', 'exact accessible label of the form')
  .action(async (url, o) => {
    await ensureVacant(o.tools, o.name)
    const examples = JSON.parse(await readFile(o.examples, 'utf8'))
    const spec = await discoverSearch(url, { examples, form: o.form })
    const file = await saveTool(o.tools, learned({ name: o.name, ...spec }))
    const { inputs, columns } = spec.contract
    console.log(JSON.stringify({ file, inputs, columns }, null, 2))
  })
program
  .command('draft-filter <helpFile>')
  .description(
    'Propose a local filter profile from saved help and examples, without running the program.',
  )
  .requiredOption('--examples <file>')
  .requiredOption('--executable <path>', 'owner-selected executable for the draft')
  .requiredOption('--out <file>', 'new private profile file')
  .action(async (file, o) => {
    const { draft, review } = draftFilter(
      o.executable,
      await readFile(file, 'utf8'),
      JSON.parse(await readFile(o.examples, 'utf8')),
    )
    await writeFile(o.out, JSON.stringify(draft, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    console.log(JSON.stringify({ file: o.out, ...review }, null, 2))
  })
cmd('learn-filter <profile>')
  .description(
    'Select a local text filter configuration from input/output pairs, validating a held-out input.',
  )
  .requiredOption('--name <name>')
  .requiredOption('--examples <file>')
  .requiredOption(
    '--confirm-filter',
    'I trust the local executable and every listed option combination',
  )
  .action(async (file, o) => {
    await ensureVacant(o.tools, o.name)
    const examples = JSON.parse(await readFile(o.examples, 'utf8'))
    const spec = await learnFilter(file, o.name, examples)
    const saved = await saveTool(o.tools, learned(spec))
    const { program, candidates, training, heldOut, selected } = spec.contract
    console.log(
      JSON.stringify({ file: saved, program, candidates, training, heldOut, selected }, null, 2),
    )
  })
program
  .command('preview-python-kit <plan>')
  .option('--allow-python <module>', 'approve one module for signature inspection', add, [])
  .description(
    'Preview function trials for an entire Python collection without invoking the candidates.',
  )
  .action(async (file, o) =>
    console.log(
      JSON.stringify((await planKit(await reviewedExamples(file), o.allowPython)).report, null, 2),
    ),
  )
program
  .command('learn-python-kit <plan>')
  .description('Verify an entire reviewed Python plan and publish only if every tool passes.')
  .option('--allow-python <module>', 'approve a reviewed Python module', add, [])
  .requiredOption('--expect-plan <digest>', 'require the exact reviewed plan and source revisions')
  .requiredOption('--confirm-python', 'run these trusted pure Python candidates')
  .requiredOption('--out <directory>', 'new tool directory')
  .action(async (file, o) => {
    const kit = await planKit(await reviewedExamples(file), o.allowPython)
    console.log(JSON.stringify(await kit.install(o.out, o.expectPlan), null, 2))
  })
program
  .command('inspect-sheet <file>')
  .description('Check the row-local XLSX formula graph without opening the workbook in Calc.')
  .option('--show-examples', 'include reviewed headers, cell values and formulas')
  .action(async (file, o) =>
    console.log(JSON.stringify(await inspectSheet(file, o.showExamples), null, 2)),
  )
program
  .command('compare-sheet <file>')
  .description(
    'Compare matching column mappings on nearby inputs. Does not publish or select a tool.',
  )
  .requiredOption('--pin <digest>')
  .requiredOption('--examples <file>')
  .requiredOption('--confirm-sheet', 'verify distinguishing questions in LibreOffice Calc')
  .option('--show-examples', 'show the proposed input and its alternative predictions')
  .option('--bind <field=column>', 'require a reviewed column (repeatable)', add, [])
  .action(async (file, o) => {
    const { compareSheet } = await import('./sheet/index.js')
    console.log(
      JSON.stringify(
        await compareSheet(file, o.pin, await reviewedExamples(o.examples), o.bind, o.showExamples),
        null,
        2,
      ),
    )
  })
cmd('learn-sheet <file>')
  .option(
    '--previous <file>',
    'require the same tool name and original labeled examples when learning an upgrade',
  )
  .description('Infer input and result columns and verify using isolated LibreOffice Calc.')
  .requiredOption('--pin <digest>')
  .requiredOption('--name <name>')
  .requiredOption('--examples <file>')
  .requiredOption(
    '--confirm-sheet',
    'recalculate reviewed numeric rows using local LibreOffice Calc',
  )
  .option(
    '--bind <field=column>',
    'require a reviewed input or output column (repeatable)',
    add,
    [],
  )
  .action(async (file, o) => {
    await ensureVacant(o.tools, o.name)
    const previous =
      o.previous === undefined
        ? undefined
        : capability.parse(await reviewedExamples(o.previous)).contract
    if (previous && previous.provider !== 'sheet') throw new Error('SHEET_PREVIOUS')
    const { declaration, report } = await learnSheet(
      file,
      o.pin,
      o.name,
      await reviewedExamples(o.examples),
      o.bind,
      previous,
    )
    const path = await saveTool(o.tools, learned(declaration))
    console.log(JSON.stringify({ ...report, file: path }, null, 2))
  })
program
  .command('compare-jsdoc <file>')
  .description('Compare literal examples in JSDoc and Markdown without running either file.')
  .requiredOption('--reference <file>', 'one approved Markdown document')
  .option('--show-examples', 'include the literal inputs and answers')
  .action(async (file, o) => {
    const { compareJsdoc } = await import('./jsdoc/reference.js')
    console.log(JSON.stringify(await compareJsdoc(file, o.reference, o.showExamples), null, 2))
  })
program
  .command('inspect-jsdoc <file>')
  .description('Statically group literal JSDoc examples. Does not execute module code.')
  .option('--show-examples', 'include raw approved literal arguments and expected results')
  .action(async (file, o) =>
    console.log(JSON.stringify(await inspectJsdoc(file, o.showExamples), null, 2)),
  )
cmd('learn-jsdoc <file>')
  .description('Check named exports against their own documentation and independent tests.')
  .requiredOption('--plan <file>')
  .requiredOption('--pin <digest>', 'exact reviewed source digest')
  .requiredOption('--confirm-jsdoc', 'run a trusted pure CommonJS module')
  .option('--allow-export <method>', 'allow exactly the reviewed exports (repeatable)', add, [])
  .action(async (file, o) => {
    const batch = await prepareJsdoc(file, o.pin, o.allowExport, await reviewedExamples(o.plan))
    for (const name of batch.names) await ensureVacant(o.tools, name)
    const { declarations, report } = await batch.learn()
    const files = await install(
      o.tools,
      declarations.map((t) => learned(t)),
    )
    console.log(JSON.stringify({ ...report, files }, null, 2))
  })
program
  .command('inspect-python <module>')
  .description('List supported public signatures without importing a user file.')
  .action(async (file) => console.log(JSON.stringify(await previewPython(file), null, 2)))
cmd('learn-python <module>')
  .description('Infer one public function, argument order and output projection from examples.')
  .requiredOption('--expect-source <digest>', 'require the reviewed source SHA-256')
  .requiredOption(
    '--candidate <name>',
    'one trusted pure Python function to try (repeatable)',
    add,
    [],
  )
  .option(
    '--bind <alias=parameter>',
    'require an explicitly reviewed parameter match (repeatable)',
    add,
    [],
  )
  .requiredOption('--name <name>')
  .requiredOption('--examples <file>')
  .requiredOption('--confirm-python', 'run only these reviewed pure functions on local data')
  .option(
    '--previous <file>',
    'compare a new module against the same reviewed cases and public types',
  )
  .option('--pin <digest>', 'previous tool fingerprint')
  .action(async (file, o) => {
    await ensureVacant(o.tools, o.name)
    if ((o.pin === undefined) !== (o.previous === undefined)) throw new Error('PYTHON_PIN')
    const previous =
      o.previous === undefined ? undefined : capability.parse(await reviewedExamples(o.previous))
    if (
      previous &&
      (previous.evidence.fingerprint !== o.pin || previous.contract.provider !== 'python')
    )
      throw new Error('PYTHON_PIN')
    const old = previous?.contract.provider === 'python' ? previous.contract : undefined
    const source = await reviewedSource(file, o.expectSource)
    const task = preparePython(
      source,
      o.name,
      await reviewedExamples(o.examples),
      o.candidate,
      o.bind,
      old,
    )
    const spec = await task()
    const tool = learned(spec)
    const saved = await saveTool(o.tools, tool)
    const {
      method,
      parameters,
      fields,
      training,
      heldOut,
      replayed,
      candidates,
      probes,
      sourceDigest,
    } = spec.contract
    console.log(
      JSON.stringify(
        {
          name: spec.name,
          method,
          parameters,
          fields,
          training,
          heldOut,
          replayed,
          sourceDigest,
          candidates,
          probes,
          file: saved,
          fingerprint: tool.evidence.fingerprint,
          authorization: 'none',
          ...(old
            ? {
                previous: o.pin,
                changedSource: old.sourceDigest !== sourceDigest,
                changedMethod: old.method !== method,
                changedParameters: JSON.stringify(old.parameters) !== JSON.stringify(parameters),
                changedProjection: JSON.stringify(old.fields) !== JSON.stringify(fields),
              }
            : {}),
        },
        null,
        2,
      ),
    )
  })
program
  .command('review-images <file>')
  .description(
    'Validate one local PNG manifest and print a snapshot digest without starting a reader.',
  )
  .action(async (file) => {
    const { sourceDigest, items } = await imageCollection(file)
    let bytes = 0
    for (const image of items.values()) bytes += image.bytes.length
    console.log(
      JSON.stringify({ sourceDigest, images: items.size, bytes, authorization: 'none' }, null, 2),
    )
  })
program
  .command('discover-readers')
  .description('Measure selected local readers on a built-in PNG, without a user collection.')
  .requiredOption('--reader <name>', 'magick, exiftool, sips or tesseract (repeatable)', add, [])
  .requiredOption('--confirm-images', 'start the selected trusted local readers')
  .action(async (o) => console.log(JSON.stringify(await discoverReaders(o.reader), null, 2)))
cmd('learn-image <file>')
  .description('Infer PNG measurements or printed text from a reviewed local collection.')
  .requiredOption('--name <name>')
  .requiredOption('--examples <file>')
  .requiredOption('--reader <name>', 'magick, exiftool, sips or tesseract (repeatable)', add, [])
  .requiredOption('--confirm-images', 'approve this collection and these local programs')
  .option('--expect-images <digest>', 'require the snapshot reviewed in the preview')
  .option('--previous <file>', 'revalidate a reviewed raster manifest in a new directory')
  .option('--pin <digest>', 'expect this previous tool fingerprint')
  .action(async (file, o) => {
    await ensureVacant(o.tools, o.name)
    if ((o.previous === undefined) !== (o.pin === undefined)) throw new Error('RASTER_PIN')
    const previous =
      o.previous === undefined ? undefined : capability.parse(await reviewedExamples(o.previous))
    if (
      previous &&
      (previous.evidence.fingerprint !== o.pin || previous.contract.provider !== 'raster')
    )
      throw new Error('RASTER_PIN')
    const old = previous?.contract.provider === 'raster' ? previous.contract : undefined
    const { name, contract } = await learnImage(
      file,
      o.name,
      await reviewedExamples(o.examples),
      o.reader,
      o.expectImages,
      old,
    )
    const tool = learned({ name, origin: 'file:raster', path: '/' + name, contract })
    const saved = await saveTool(o.tools, tool)
    const { fields, engines, training, heldOut, sourceDigest } = contract
    console.log(
      JSON.stringify(
        {
          file: saved,
          name,
          readers: engines.map((e) => e.reader),
          fields,
          training,
          heldOut,
          sourceDigest,
          fingerprint: tool.evidence.fingerprint,
          authorization: 'none',
          ...(old
            ? {
                previous: o.pin,
                changedSource: old.sourceDigest !== sourceDigest,
                changedReaders: JSON.stringify(old.engines) !== JSON.stringify(engines),
                added: contract.members.length - old.members.length,
              }
            : {}),
        },
        null,
        2,
      ),
    )
  })
cmd('learn-wasm <file>')
  .description('Infer a pure numerical operation from a trusted local WebAssembly module.')
  .requiredOption('--name <name>')
  .requiredOption('--examples <file>')
  .requiredOption('--confirm-wasm', 'test eligible functions of this reviewed read-only module')
  .action(async (file, o) => {
    await ensureVacant(o.tools, o.name)
    const info = await lstat(o.examples)
    if (!info.isFile() || info.size > 16 * 1024) throw new Error('WASM_EXAMPLES')
    const { name, contract } = await learnWasm(
      file,
      o.name,
      JSON.parse(await readFile(o.examples, 'utf8')),
    )
    const path = await saveTool(
      o.tools,
      learned({ name, origin: 'file:wasm', path: '/' + name, contract }),
    )
    console.log(
      JSON.stringify(
        {
          file: path,
          name,
          sourceDigest: contract.sourceDigest,
          exportName: contract.exportName,
          parameters: contract.parameters,
          training: contract.training,
          heldOut: contract.heldOut,
          candidates: contract.candidates,
          authorization: 'none',
        },
        null,
        2,
      ),
    )
  })
cmd('import-rpc <file>')
  .description(
    'Import selected read-only OpenRPC methods offline, using a separately approved loopback URL.',
  )
  .requiredOption('--url <url>')
  .requiredOption('--method <name>', 'one reviewed public method (repeatable)', add, [])
  .action(async (file, o) => {
    if (!(await lstat(file)).isFile() || (await lstat(file)).size > 1024 * 1024)
      throw new Error('RPC_DOCUMENT')
    const { tools, report } = importRpc(await readFile(file), o.url, o.method)
    const files = await install(
      o.tools,
      tools.map((t) => learned(t)),
    )
    console.log(JSON.stringify({ files, report, authorization: 'none' }, null, 2))
    if (!files.length) process.exitCode = 1
  })
cmd('learn-dataset <file>')
  .description(
    'Find a unique key in a reviewed CSV, TSV, JSON, XLSX, ODS or SQLite snapshot and select output columns.',
  )
  .requiredOption('--name <name>')
  .option('--examples <file>', 'infer the key and output columns from independent examples')
  .option('--key <name>', 'exact column header for lookup')
  .option('--column <name>', 'include this output column (repeatable)', add, [])
  .action(async (file, o) => {
    await ensureVacant(o.tools, o.name)
    if (o.examples !== undefined && (o.key !== undefined || o.column.length))
      throw new Error('DATASET_SOURCE_OPTIONS')
    const { name, contract } =
      o.examples !== undefined
        ? await learnDatasetExamples(file, o.name, await reviewedExamples(o.examples))
        : await learnDataset(file, o.name, { key: o.key, columns: o.column })
    const path = await saveTool(
      o.tools,
      learned({ name, origin: 'file:dataset', path: '/' + name, contract }),
    )
    const { format, sourceDigest, rows, columns, keyColumn, automatic, selected } = contract
    console.log(
      JSON.stringify(
        {
          file: path,
          format,
          sourceDigest,
          rows,
          columns,
          keyColumn,
          automatic,
          selected,
          ...(contract.projection
            ? { projection: contract.projection, outputs: contract.outputs.map((o) => o.name) }
            : {}),
          authorization: 'none',
        },
        null,
        2,
      ),
    )
  })
cmd('learn-site <urls...>')
  .description(
    'Discover tables, cards and demonstration opportunities on explicitly selected local pages.',
  )
  .requiredOption(
    '--confirm-read',
    'read the listed public test pages without following links or interacting',
  )
  .option('--prefix <name>', 'tool name prefix', 'site')
  .action(async (urls, o) => {
    const { tools, report } = await discoverSite(urls, o.prefix)
    const files = await install(
      o.tools,
      tools.map((t) => learned(t)),
    )
    console.log(JSON.stringify({ report, files, authorization: 'none' }, null, 2))
    if (!files.length) process.exitCode = 1
  })
cmd('learn-table <url>')
  .description('Learn a read-only row lookup from a visible local HTML table.')
  .option('--key <header>', 'unique key column by exact visible header')
  .option('--examples <file>', 'learn a key and projection from 3 to 12 reviewed row examples')
  .requiredOption('--name <name>', 'MCP tool name')
  .option('--caption <text>', 'exact visible table caption')
  .action(async (url, o) => {
    await ensureVacant(o.tools, o.name)
    if (
      (o.examples === undefined) === (o.key === undefined) ||
      (o.examples !== undefined && o.caption !== undefined)
    )
      throw new Error('TABLE_SOURCE_OPTIONS')
    let spec
    if (o.examples !== undefined) {
      const info = await lstat(o.examples)
      if (!info.isFile() || info.size > 512 * 1024) throw new Error('TABLE_EXAMPLES')
      spec = await learnTableExamples(url, parseJson(await readFile(o.examples)))
    } else spec = await discoverTable(url, o.key, o.caption)
    const tool = learned({ name: o.name, ...spec })
    const file = await saveTool(o.tools, tool)
    console.log(
      JSON.stringify(
        {
          file,
          key: spec.contract.key,
          columns: spec.contract.columns,
          projection: spec.contract.projection,
        },
        null,
        2,
      ),
    )
  })
cmd('learn-help <program> <file>')
  .description('Analyze saved help text. Only verified local bindings become tools.')
  .action(async (program, file, o) => {
    const { tools, report } = await discoverHelp(program, await readFile(file, 'utf8'))
    const files = await install(o.tools, tools.map(fromLocalTool))
    console.log(JSON.stringify({ report, files }, null, 2))
  })
cmd('learn-packs')
  .description('Discover installed CLI packs and verify fixed actions with sample data.')
  .action(async (o) => {
    const { tools, report } = await discoverPacks()
    const files = await install(o.tools, tools.map(fromLocalTool))
    console.log(JSON.stringify({ report, files }, null, 2))
    if (!files.length) process.exitCode = 1
  })
cmd('learn-desktop <app>')
  .description('Read interfaces of one macOS app or learn native MeasureDesk controls.')
  .action(async (app, o) => {
    const { tools, report } = await discoverDesktop(app)
    const files = await install(o.tools, tools.map(fromLocalTool))
    console.log(JSON.stringify({ report, files }, null, 2))
    if (!files.length) process.exitCode = 1
  })
cmd('learn-pandoc')
  .description('Discover and verify installed Pandoc text conversions.')
  .action(async (o) => {
    const tools = await discoverPandoc()
    for (const file of await install(o.tools, tools)) console.log(file)
  })
cmd('teach-flow <url>')
  .description(
    'Learn a multi-step task. Shift-click the resulting text to finish each demonstration.',
  )
  .requiredOption('--name <name>')
  .requiredOption('--confirm-write', 'Authorize the real actions in the demonstrations')
  .option('--examples <count>', 'Demonstrations to align (1-8)', Number, 1)
  .option('--reload', 'Verify the result after reloading the page')
  .action(async (url, o) => {
    const browser = await launch(false)
    try {
      const tool = await teachFlow(browser, {
        url,
        name: o.name,
        examples: o.examples,
        directory: o.tools,
        reload: o.reload,
      })
      console.log(await saveTool(o.tools, tool))
    } finally {
      await browser.close()
    }
  })
cmd('teach <url>')
  .description('Demonstrate a real same-page submission in a clean browser.')
  .option('--name <name>', 'override the generated tool name')
  .option('--match <field>', 'output must show this submitted field')
  .requiredOption('--confirm-write', 'I authorize one real demonstration on this test app')
  .action(async (url, o) => {
    const browser = await launch(false)
    try {
      console.log(
        await saveTool(
          o.tools,
          await teach(browser, { url, name: o.name, match: o.match, directory: o.tools }),
        ),
      )
    } finally {
      await browser.close()
    }
  })
cmd('learn-native <source>')
  .description(
    'Find a unique AppKit control route by compiling and exercising a trusted Swift panel.',
  )
  .requiredOption(
    '--confirm-native',
    'run the reviewed source and try its buttons as the local user',
  )
  .requiredOption('--name <name>')
  .requiredOption(
    '--examples <file>',
    'explicit training and held-out inputs with expected outputs',
  )
  .action(async (file, o) => {
    await ensureVacant(o.tools, o.name)
    const examples = JSON.parse(await readFile(o.examples, 'utf8'))
    const { name, contract } = await learnNative(file, o.name, examples)
    const path = await saveTool(
      o.tools,
      learned({ name, origin: 'native:appkit', path: '/' + name, contract }),
    )
    const { training, heldOut, candidates } = contract
    console.log(
      JSON.stringify({ file: path, training, heldOut, candidates, authorization: 'none' }, null, 2),
    )
  })
cmd('learn-vim')
  .description('Select a built-in system Vim text transformation using offline examples.')
  .requiredOption('--confirm-vim', 'test the supported in-memory text operations')
  .option('--max-steps <count>', 'try one or two consecutive built-in operations', '1')
  .requiredOption('--name <name>')
  .requiredOption('--examples <file>')
  .action(async (o) => {
    await ensureVacant(o.tools, o.name)
    if (!['1', '2'].includes(o.maxSteps)) throw new Error('VIM_MAX_STEPS')
    const { name, contract } = await learnVim(
      o.name,
      JSON.parse(await readFile(o.examples, 'utf8')),
      Number(o.maxSteps),
    )
    const file = await saveTool(
      o.tools,
      learned({ name, origin: 'editor:vim', path: '/' + name, contract }),
    )
    const { command, training, heldOut, candidates } = contract
    console.log(
      JSON.stringify(
        {
          file,
          command,
          steps: contract.chain ? [command, contract.chain.second] : [command],
          training,
          heldOut,
          candidates,
          authorization: 'none',
        },
        null,
        2,
      ),
    )
  })
cmd('learn-editor')
  .description('Select a built-in VS Code transformation from plaintext examples.')
  .requiredOption('--confirm-editor', 'start a local VS Code extension test instance')
  .option('--max-steps <count>', 'try one or two consecutive built-in actions', '1')
  .requiredOption('--name <name>')
  .requiredOption('--examples <file>')
  .action(async (o) => {
    await ensureVacant(o.tools, o.name)
    if (!['1', '2'].includes(o.maxSteps)) throw new Error('EDITOR_MAX_STEPS')
    const { name, contract } = await learnEditor(o.name, await reviewedExamples(o.examples), {
      maxSteps: Number(o.maxSteps),
    })
    const file = await saveTool(
      o.tools,
      learned({ name, origin: 'editor:vscode', path: '/' + name, contract }),
    )
    const { command, training, heldOut, candidates } = contract
    console.log(
      JSON.stringify(
        {
          file,
          command,
          steps: contract.chain ? [command, contract.chain.second] : [command],
          training,
          heldOut,
          candidates,
          authorization: 'none',
        },
        null,
        2,
      ),
    )
  })
cmd('show-widget <url>')
  .description(
    'Demonstrate one calculator action three times, then verify each example on a fresh isolated page.',
  )
  .requiredOption('--name <name>')
  .requiredOption('--confirm-widget', 'demonstrate approved local controls with non-sensitive data')
  .action(async (url, o) => {
    await ensureVacant(o.tools, o.name)
    const spec = await showWidget(url)
    const file = await saveTool(o.tools, learned({ name: o.name, ...spec }))
    const { inputs, route, training, heldOut } = spec.contract
    console.log(
      JSON.stringify({ file, inputs, route, training, heldOut, authorization: 'none' }, null, 2),
    )
  })
cmd('learn-wizard <url>')
  .description('Infer a multi-step action sequence on a reviewed, self-contained local calculator.')
  .requiredOption('--name <name>')
  .requiredOption('--examples <file>')
  .requiredOption(
    '--confirm-wizard',
    'exercise multiple approved buttons with non-sensitive samples',
  )
  .action(async (url, o) => {
    await ensureVacant(o.tools, o.name)
    const spec = await discoverWizard(url, await reviewedExamples(o.examples))
    const file = await saveTool(o.tools, learned({ name: o.name, ...spec }))
    const { training, heldOut, candidates, steps, terminal, probes, survivors } = spec.contract
    console.log(
      JSON.stringify(
        {
          file,
          steps: steps.map(({ fields, button }) => ({ fields, button })),
          output: terminal.output,
          candidates,
          probes,
          survivors,
          training,
          heldOut,
          authorization: 'none',
        },
        null,
        2,
      ),
    )
  })
cmd('learn-widget <url>')
  .description('Infer a control route on a self-contained read-only local test page.')
  .requiredOption('--name <name>')
  .requiredOption('--examples <file>')
  .requiredOption('--confirm-widget', 'exercise the reviewed local controls with sample data')
  .action(async (url, o) => {
    await ensureVacant(o.tools, o.name)
    const spec = await discoverWidget(url, {
      examples: JSON.parse(await readFile(o.examples, 'utf8')),
    })
    const file = await saveTool(o.tools, learned({ name: o.name, ...spec }))
    const { training, heldOut, candidates } = spec.contract
    console.log(
      JSON.stringify({ file, training, heldOut, candidates, authorization: 'none' }, null, 2),
    )
  })
cmd('import-graphql <file>')
  .description(
    'Compile fixed queries from a local GraphQL SDL file without contacting the endpoint.',
  )
  .requiredOption('--url <url>')
  .option('--operation <name>', 'include a specific root query (repeatable)', add, [])
  .action(async (file, o) => {
    const { report, tools } = importGraphql(await readFile(file, 'utf8'), o.url, o.operation)
    const files = await install(
      o.tools,
      tools.map((t) => learned(t)),
    )
    console.log(JSON.stringify({ report, files, authorization: 'none' }, null, 2))
    if (!files.length) process.exitCode = 1
  })
cmd('import-spec <file>')
  .description(
    'Compile supported nested GET operations from a local OpenAPI document, with a coverage report.',
  )
  .requiredOption('--origin <origin>')
  .option('--operation <id>', 'consider only these operation IDs (repeatable)', add, [])
  .option(
    '--lookup-key <column>',
    'select one array operation and expose a local lookup by unique column',
  )
  .option('--examples <file>', 'select a documented array and columns from reviewed sample rows')
  .option('--name <alias>', 'public name for a query selected by examples')
  .option(
    '--candidate <id>',
    'approve this documented array GET for live examples (repeatable)',
    add,
    [],
  )
  .option('--confirm-read', 'allow reading the specified local GET responses')
  .action(async (file, o) => {
    if (o.examples !== undefined || o.name !== undefined || o.candidate.length || o.confirmRead) {
      if (
        o.examples === undefined ||
        !o.name ||
        !o.candidate.length ||
        !o.confirmRead ||
        o.operation.length ||
        o.lookupKey !== undefined
      )
        throw new Error('SPEC_EXAMPLES_OPTIONS')
      await ensureVacant(o.tools, o.name)
      const info = await lstat(file)
      if (!info.isFile() || info.size > 2 * 1024 * 1024) throw new Error('SPEC_DOCUMENT')
      const spec = await learnSpecExamples(
        parseJson(await readFile(file)),
        o.origin,
        o.name,
        await reviewedExamples(o.examples),
        o.candidate,
      )
      const path = await saveTool(o.tools, learned(spec))
      const { operation, examples, lookup } = spec.contract
      console.log(
        JSON.stringify(
          { file: path, name: o.name, operation, lookup, examples, authorization: 'none' },
          null,
          2,
        ),
      )
      return
    }
    if (o.lookupKey !== undefined && o.operation.length !== 1)
      throw new Error('SPEC_LOOKUP_OPERATION')
    const doc = parseJson(await readFile(file))
    const { report, tools } =
      o.lookupKey !== undefined
        ? importSpecLookup(doc, o.origin, o.operation[0], o.lookupKey)
        : importSpec(doc, o.origin, o.operation)
    const files = await install(
      o.tools,
      tools.map((t) => learned(t)),
    )
    console.log(JSON.stringify({ report, files, authorization: 'none' }, null, 2))
    if (!files.length) process.exitCode = 1
  })
cmd('learn-json <url>')
  .description('Learn GET parameters and nested JSON fields from training and held-out examples.')
  .requiredOption('--name <name>')
  .requiredOption('--examples <file>', 'JSON examples including expected scalar fields or rows')
  .requiredOption('--confirm-read', 'allow live GET requests to this known read-only test endpoint')
  .action(async (url, o) => {
    await ensureVacant(o.tools, o.name)
    const raw = JSON.parse(await readFile(o.examples, 'utf8'), (key, value) => {
      if (key === '__proto__') throw new Error('JSON_EXAMPLES')
      return value
    })
    const { spec, report } = await learnJson(url, raw)
    const file = await saveTool(o.tools, learned({ name: o.name, ...spec }))
    console.log(JSON.stringify({ file, ...report }, null, 2))
  })
cmd('import <file>')
  .description('Learn documented GET operations from a local OpenAPI 3.1 JSON document.')
  .option(
    '--rea <evidence>',
    'check a complete REA inspect_api_contract record against this document',
  )
  .requiredOption('--origin <origin>')
  .action(async (file, o) => {
    const source = await readFile(file)
    const tools = o.rea
      ? fromRea(JSON.parse(await readFile(o.rea, 'utf8')), source, o.origin)
      : fromOpenAPI(JSON.parse(source.toString('utf8')), o.origin)
    for (const file of await install(o.tools, tools)) console.log(file)
  })
cmd('catalog [query]')
  .description('Search installed manifests offline and show minimal single-tool client arguments.')
  .action(async (query, o) =>
    console.log(JSON.stringify(catalog(await loadTools(o.tools), query), null, 2)),
  )
cmd('diff <candidate>')
  .description('Compare two complete sets of learned tools offline.')
  .action(async (candidate, o) =>
    console.log(JSON.stringify(await compareTools(o.tools, candidate), null, 2)),
  )
cmd('promote <candidate>')
  .description('Publish a reviewed set into a new directory and retain the old manifests.')
  .requiredOption('--review <digest>')
  .requiredOption('--out <directory>')
  .action(async (candidate, o) =>
    console.log(JSON.stringify(await promoteTools(o.tools, candidate, o.review, o.out), null, 2)),
  )
cmd('inspect')
  .description('Validate declarations and show the evidence and contracts.')
  .action(async (o) => console.log(JSON.stringify(await loadTools(o.tools), null, 2)))
runtime('repair <request>')
  .description(
    'Relearn visible lookup labels in a new catalog after matching independent examples.',
  )
  .requiredOption('--out <directory>', 'a fresh candidate directory')
  .action(async (file, o) => {
    if (o.team || o.pin || o.readback.length || o.workflow.length)
      throw new Error('REPAIR_REQUIRES_BASE_TOOLS')
    const request = JSON.parse(await readFile(file, 'utf8'))
    console.log(JSON.stringify(await repairTools(o.tools, request, o.out, o), null, 2))
  })
runtime('draft-team <file>')
  .description(
    'Derive role assignments and handoffs from an approved workflow by provider, origin and effect.',
  )
  .requiredOption('--out <file>', 'new team file outside the manifest directory')
  .action(async (file, o) => {
    if (o.team !== undefined || o.pin !== undefined || o.readback.length > 1 || o.workflow.length)
      throw new Error('TEAM_REQUIRES_BASE_TOOLS')
    await checkDestination(o.out, o.tools)
    const allowed = (await resolveGrants(o)).authorize(await loadTools(o.tools))
    const definition = async (path: string) =>
      JSON.parse(await readFile(path, 'utf8'), (key, value) => {
        if (key === '__proto__') throw new Error('TEAM_INVALID')
        return value
      })
    const check = o.readback.length ? await definition(o.readback[0]) : undefined
    const team = draftTeam(o.out, await definition(file), allowed, check)
    const proposed = JSON.stringify(team, null, 2) + '\n'
    // Preflight the actual reduced worker catalogs and optional independent
    // observer in memory. An invalid draft must never be written.
    const instance = await teamRuntime(o.tools, { ...o, readback: [] }, o.out, proposed)
    await instance.server.close().finally(instance.stop)
    await writeFile(o.out, proposed, { flag: 'wx', mode: 0o600 })
    console.log(
      JSON.stringify({ authorization: 'none', ...instance.review, roles: team.roles }, null, 2),
    )
  })
runtime('team-plan <file>')
  .description('Review owners, field transfers and tool revisions without running the workflow.')
  .action(async (file, o) => {
    if (o.team !== undefined) throw new Error('Specify a single team file')
    const team = await teamRuntime(o.tools, o, file)
    try {
      console.log(JSON.stringify(team.review, null, 2))
    } finally {
      await team.server.close().finally(team.stop)
    }
  })
runtime('agent-config <file>')
  .description('Generate a direct MCP configuration for one reviewed role.')
  .requiredOption('--role <name>')
  .action(async (file, o) => {
    if (o.team !== undefined) throw new Error('Specify a single team file')
    const team = await teamRuntime(o.tools, o, file)
    try {
      console.log(JSON.stringify(team.roleConfig(o.role), null, 2))
    } finally {
      await team.server.close().finally(team.stop)
    }
  })
runtime('config')
  .description('Generate a local MCP client configuration with absolute paths.')
  .action(async (o) => {
    const instance = await runtimeFor(o.tools, o)
    await instance.server.close().finally(instance.stop)
    const options =
      'pin' in instance
        ? { ...o, pin: instance.pin }
        : 'revision' in instance
          ? { ...o, pin: instance.revision }
          : o
    console.log(
      JSON.stringify(
        { mcpServers: { any2mcp: transportOptions(resolve(o.tools), options) } },
        null,
        2,
      ),
    )
  })
runtime('export-profiles')
  .description(
    'Test one pinned read-only MCP configuration per approved operation and publish a private directory.',
  )
  .requiredOption('--out <directory>', 'new directory for the individual configurations')
  .action(async (o) =>
    console.log(JSON.stringify(await exportProfiles(o.tools, o.out, o), null, 2)),
  )
const teaching = (name: string) =>
  runtime(name)
    .option(
      '--keep-examples',
      'save task inputs and expected outputs in a separate private workspace file for future checks',
    )
    .requiredOption('--workspace <directory>', 'private output directory for new task bundles')
    .requiredOption(
      '--confirm-samples',
      'allow direct read-only calls and independent replay of non-sensitive examples',
    )
teaching('teacher-config')
  .description('Print a pinned MCP configuration for recording live read-only demonstrations.')
  .action(async (o) =>
    console.log(JSON.stringify(await teacherConfig(o.tools, o.workspace, o), null, 2)),
  )
teaching('teacher')
  .description('Serve a pinned MCP recording session on stdio. Use teacher-config first.')
  .action(async (o) => serveTeacher(o.tools, o.workspace, o))
teaching('teacher-ui')
  .description('Open the local teaching desk with a fresh browser and a private stdio session.')
  .action(async (o) =>
    teacherUI((await teacherConfig(o.tools, o.workspace, o)).mcpServers.any2mcp_teacher),
  )
runtime('studio-config')
  .description(
    'Review a read-only catalog and print a pinned MCP configuration for learning new tasks.',
  )
  .requiredOption('--workspace <directory>', 'private output directory for new task bundles')
  .requiredOption(
    '--confirm-samples',
    'allow approved tools to receive non-sensitive examples, probes and intermediates',
  )
  .action(async (o) =>
    console.log(JSON.stringify(await studioConfig(o.tools, o.workspace, o), null, 2)),
  )
runtime('studio')
  .description(
    'Serve a pinned local MCP learning workspace over stdio. Use studio-config to review the scope.',
  )
  .requiredOption('--workspace <directory>', 'private output directory for new task bundles')
  .requiredOption(
    '--confirm-samples',
    'allow approved tools to receive non-sensitive examples, probes and intermediates',
  )
  .action(async (o) => serveStudio(o.tools, o.workspace, o))
runtime('serve-batch <tasks...>')
  .description(
    'Expose the public read tasks in one reviewed batch over stdio. Requires the batch --pin.',
  )
  .option('--recorded', 'serve approved recorded workflows with repeated operations')
  .option(
    '--agree-as <name>',
    'expose just one operation that requires every approved task to agree',
  )
  .action((tasks, o) => serveBatch(o.tools, tasks, o, o.recorded, o.agreeAs))
runtime('serve')
  .description('Serve approved tools over stdio.')
  .action((o) => serve(o.tools, o))
runtime('list')
  .description('List tools as seen by an MCP client.')
  .action(async (o) =>
    console.log(JSON.stringify(await withClient(o.tools, o, (c) => c.listTools()), null, 2)),
  )
runtime('call <name> <json>')
  .description('Call one tool over MCP.')
  .action(async (name, json, o) =>
    console.log(
      JSON.stringify(await withClient(o.tools, o, (c) => call(c, name, JSON.parse(json))), null, 2),
    ),
  )
runtime('pipe <from> <to> <json>')
  .description('Pass a single string field between tools, e.g. lookup.title save.title.')
  .action(async (from, to, json, o) =>
    console.log(
      JSON.stringify(
        await withClient(o.tools, o, (c) => pipe(c, from, to, JSON.parse(json))),
        null,
        2,
      ),
    ),
  )
program
  .command('batch-pin <revisions...>')
  .description('Combine 2–16 independently reviewed taskName=pin pairs into a batch pin.')
  .action((items: string[]) => {
    const rows = items.map((item) => {
      const [name, pin, ...rest] = item.split('=')
      if (!name || !pin || rest.length) throw new Error('BATCH_INVALID_REVISIONS')
      return { name, pin }
    })
    console.log(batchPin(rows))
  })
cmd('preview-discovery <file>')
  .description(
    'Inspect graph source identities and build a deny-by-default flow policy template without invoking tools.',
  )
  .action(async (file, o) =>
    console.log(JSON.stringify(await previewDiscovery(file, o.tools), null, 2)),
  )
runtime('discover <file>')
  .description('Find a unique read-only route from unordered sources and end-to-end examples.')
  .option('--allow-operation <id>', 'approve an OpenAPI array GET operation (repeatable)', add, [])
  .option('--confirm-read', 'approve reading the specified loopback sources')
  .requiredOption('--confirm-samples', 'allow replaying non-sensitive examples')
  .option(
    '--flow-policy <file>',
    'only permit direct transfers named in a separately reviewed graph policy',
  )
  .option(
    '--confirm-handoffs',
    'allow approved catalog tools to receive trial intermediate values from any approved source',
  )
  .option(
    '--suggest-keys',
    'allow probing and displaying a new input key from an approved source on ambiguity',
  )
  .option(
    '--keep-examples',
    'also export the derived project with raw examples, intermediate values and source declarations',
  )
  .requiredOption('--out <directory>', 'new local MCP bundle')
  .action(async (file, o) => {
    const report = await discover(file, o.tools, o.out, o)
    console.log(JSON.stringify(report, null, 2))
    if (report.status === 'ambiguous') process.exitCode = 2
  })

cmd('preview-lesson <file>')
  .description(
    'Inspect software boundaries and example counts without touching the referenced sources.',
  )
  .action(async (file) => console.log(JSON.stringify((await readLesson(file)).preview, null, 2)))

runtime('learn <file>')
  .description(
    'Learn operations and publish a verified MCP task from a single set of software observations.',
  )
  .option(
    '--allow-operation <id>',
    'approve a documented array GET by operation ID for live examples (repeatable)',
    add,
    [],
  )
  .option('--confirm-read', 'allow the reviewed loopback GET sources')
  .requiredOption(
    '--confirm-samples',
    'allow the chosen programs to receive non-sensitive sample values and handoffs',
  )
  .requiredOption('--out <directory>', 'new local MCP bundle')
  .action(async (file, o) =>
    console.log(JSON.stringify(await learn(file, o.tools, o.out, o), null, 2)),
  )

runtime('refresh <project...>')
  .option(
    '--allow-python-candidate <alias.method>',
    'approve one Python candidate for inline learning',
    add,
    [],
  )
  .option('--lesson', 'read one original observation lesson, retaining its route scope')
  .option(
    '--allow-operation <id>',
    'approve a documented array GET by ID for relearning (repeatable)',
    add,
    [],
  )
  .option('--agree-as <name>', 'recheck and include an agreement service in the new batch')
  .description(
    'Diagnose a pinned read-only bundle. Use --out to relearn interrupted sources in a new directory.',
  )
  .requiredOption(
    '--bundle <directory>',
    'one task or the complete batch root, with its independently reviewed --pin',
  )
  .requiredOption('--confirm-samples', 'replay all approved task examples')
  .option(
    '--recorded',
    'diagnose teacher-generated workflows using independent end-to-end examples',
  )
  .option(
    '--replace-peer <file>',
    'validate explicitly approved old and new peer services with a local test plan (repeatable)',
    add,
    [],
  )
  .option(
    '--allow-column-reorder',
    'permit reviewed snapshot columns to change order while preserving all column identities',
  )
  .option('--confirm-wizard', 'exercise approved multi-step local calculators')
  .option('--confirm-widget', 'exercise reviewed controls when relearning a widget')
  .option(
    '--confirm-rpc-rebind',
    'allow a reviewed OpenRPC named/positional parameter mode change without changing public inputs or outputs',
  )
  .option('--confirm-read', 'allow source demonstrations on the approved local read endpoint')
  .option('--restore', 're-export the verified revision unchanged to a fresh --out directory')
  .option(
    '--replace-dataset <oldDigest=newDigest>',
    'approve a pair of granted snapshots with identical columns (repeatable)',
    add,
    [],
  )
  .option('--out <directory>', 'attempt selective relearning and publish a verified candidate')
  .action(async (file, o) => {
    const result = await refresh(file, o.bundle, o, o.out)
    console.log(JSON.stringify(result, null, 2))
    if (result.status === 'drift') process.exitCode = 1
  })
runtime('challenge <project>')
  .option(
    '--allow-python-candidate <alias.method>',
    'approve one Python candidate for inline learning',
    add,
    [],
  )
  .option(
    '--allow-operation <id>',
    'approve a documented array GET for examples (repeatable)',
    add,
    [],
  )
  .description(
    'Compare shortest competing workflows on approved probe inputs, keeping the last example separate.',
  )
  .requiredOption('--probes <file>', 'approved inputs to distinguish alternatives')
  .requiredOption(
    '--confirm-samples',
    'allow the read-only candidates to receive the examples and probe inputs',
  )
  .option('--discover', 'search a granted catalog when requested by the project')
  .option('--confirm-wizard', 'exercise approved multi-step local calculators')
  .option('--confirm-widget', 'exercise approved controls')
  .option('--confirm-read', 'use approved endpoint demonstrations')
  .option('--answer <file>', 'verified answer for a probe')
  .option('--out <file>', 'save a new project with the verified answer')
  .action(async (file, o) =>
    console.log(
      JSON.stringify(
        await challenge(file, o.tools, o.probes, o, { answer: o.answer, out: o.out }),
        null,
        2,
      ),
    ),
  )
runtime('generate <project...>')
  .option(
    '--allow-python-candidate <alias.method>',
    'approve one Python candidate for inline learning',
    add,
    [],
  )
  .option(
    '--allow-operation <id>',
    'approve a documented array GET for examples (repeatable)',
    add,
    [],
  )
  .option(
    '--agree-as <name>',
    'verify and export an exact agreement service for two to four read tasks',
  )
  .option(
    '--discover',
    'allow a project with sources set to granted to search the approved read-only catalog',
  )
  .description(
    'Infer read-only MCP workflows from examples and verify each before exporting the bundle.',
  )
  .requiredOption('--out <directory>', 'new local MCP bundle')
  .requiredOption(
    '--confirm-samples',
    'allow the selected tools to receive non-sensitive examples and intermediate fields during search',
  )
  .option('--confirm-wizard', 'exercise approved multi-step local calculators')
  .option('--confirm-widget', 'exercise reviewed local page controls for inline demonstrations')
  .option('--confirm-read', 'send inline demonstrations to the specified read-only GET endpoints')
  .action(async (file, o) =>
    console.log(JSON.stringify(await generate(file, o.tools, o.out, o), null, 2)),
  )
runtime('verify <suite>')
  .option('--project', 'replay only the task examples from a generation project')
  .description('Check every sample before running a read-only regression suite over MCP.')
  .action(async (file, o) => {
    let suite: unknown
    try {
      suite = o.project
        ? projectSuite(await readProject(file))
        : JSON.parse(await readFile(file, 'utf8'))
    } catch {
      throw new Error('INVALID_SUITE_FILE: expected a readable JSON suite.')
    }
    const report = await withClient(o.tools, o, (c) => verifySuite(c, suite))
    console.log(JSON.stringify(report, null, 2))
    if (!report.ok) process.exitCode = 1
  })
async function checkDestination(file: string, directory: string) {
  if ((await realpath(dirname(resolve(file)))) === (await realpath(directory)))
    throw new Error('Place the workflow outside the manifest directory.')
  try {
    await lstat(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  throw new Error('EEXIST: choose a new workflow file.')
}
runtime('synthesize <file>')
  .description('Infer a text pipeline from examples by testing authorized local operations.')
  .requiredOption('--out <file>', 'new workflow file outside the manifest directory')
  .action(async (file, o) => {
    if (o.team !== undefined || o.readback.length || o.workflow.length)
      throw new Error('SYNTHESIS_REQUIRES_BASE_TOOLS')
    await checkDestination(o.out, o.tools)
    const request = JSON.parse(await readFile(file, 'utf8'))
    const allowed = (await resolveGrants(o)).authorize(await loadTools(o.tools))
    const { workflow, ...review } = await withClient(o.tools, o, (c) =>
      synthesize(c, request, allowed),
    )
    await writeFile(o.out, JSON.stringify(workflow, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    console.log(JSON.stringify({ file: o.out, ...review }, null, 2))
  })
runtime('suggest <requestFile>')
  .description('Generate a candidate workflow from authorized tool schemas without invoking tools.')
  .requiredOption('--out <file>', 'new workflow file outside the manifest directory')
  .action(async (file, o) => {
    await checkDestination(o.out, o.tools)
    const request = JSON.parse(await readFile(file, 'utf8'))
    const { workflow, ...review } = await withClient(o.tools, o, (c) => suggestWorkflow(c, request))
    await writeFile(o.out, JSON.stringify(workflow, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    console.log(JSON.stringify({ file: o.out, ...review }, null, 2))
  })
runtime('plan <file>')
  .description('Check a workflow against the authorized MCP catalog without invoking tools.')
  .action(async (file, o) => {
    const document = JSON.parse(await readFile(file, 'utf8'))
    console.log(
      JSON.stringify(await withClient(o.tools, o, (c) => planWorkflow(c, document)), null, 2),
    )
  })
runtime('run <file> <json>')
  .description('Execute an approved dependency graph, with at most one final write.')
  .action(async (file, json, o) => {
    const document = JSON.parse(await readFile(file, 'utf8'))
    const input = JSON.parse(json)
    console.log(
      JSON.stringify(await withClient(o.tools, o, (c) => runWorkflow(c, document, input)), null, 2),
    )
  })
program.parseAsync().catch((e: unknown) => {
  const message =
    e instanceof SyntaxError
      ? 'Invalid JSON. Check the supplied document or arguments.'
      : e instanceof z.ZodError
        ? e.issues.map((i) => i.path.join('.') + ' ' + i.message).join('\n')
        : e instanceof Error
          ? e.message
          : 'Command failed'
  console.error(message)
  process.exitCode = 1
})
