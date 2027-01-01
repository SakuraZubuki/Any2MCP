import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { promisify } from 'node:util'
import { writeWorkbook as writeODS } from '../examples/ods/workbook.mjs'
import { writeWorkbook } from '../examples/xlsx/workbook.mjs'
import { writeTemplate } from '../examples/sheet/workbook.mjs'
import { fixtures } from '../examples/raster/fixtures.mjs'
import { fixture as printWizard } from '../examples/wizard/app.mjs'
import { warehouse } from '../examples/json/warehouse.mjs'
import { catalogue } from '../examples/spec/catalogue.mjs'
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const npm = process.env.npm_execpath
const run = (cwd, cmd, ...args) =>
  execFileSync(cmd, args, { cwd, encoding: 'utf8', timeout: 120000 })
const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const pack = JSON.parse(run(root, process.execPath, npm, '--silent', 'run', 'pack:local'))
assert.equal(
  createHash('sha256')
    .update(await readFile(pack.file))
    .digest('hex'),
  pack.sha256,
)
const temp = await mkdtemp(join(tmpdir(), 'any2mcp-install-'))
try {
  run(
    temp,
    process.execPath,
    npm,
    'install',
    '--prefix',
    temp,
    '--ignore-scripts',
    '--no-fund',
    '--no-audit',
    '--prefer-offline',
    pack.file,
  )
  const installed = join(temp, 'node_modules', 'any2mcp')
  for (const file of ['macos/Session.swift', 'linux/Session.py', 'linux/Inspect.py'])
    assert.deepEqual(
      await readFile(join(installed, 'runtime', file)),
      await readFile(join(root, 'runtime', file)),
    )
  const metadata = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'))
  assert.equal(metadata.private, true)
  assert.equal(metadata.license, 'Apache-2.0')
  assert.deepEqual(
    await readFile(join(installed, 'LICENSE')),
    await readFile(join(root, 'LICENSE')),
  )
  assert.equal(metadata.scripts, undefined)
  assert.deepEqual(metadata.dependencies, pkg.dependencies)
  const cli = join(temp, 'node_modules', '.bin', 'any2mcp')
  assert.equal(run(temp, cli, '--version').trim(), pkg.version)
  const connectHelp = run(temp, cli, 'connect', '--help')
  assert.match(connectHelp, /--auto\b/)
  assert.match(connectHelp, /--discover-settings\b/)
  assert.match(connectHelp, /--discover-stepper\b/)
  assert.match(connectHelp, /--discover-choice\b/)
  assert.deepEqual((await readdir(join(installed, 'examples/live'))).sort(), [
    'ask.mjs',
    'connect.mjs',
  ])
  // Cancel before OPEN. The launcher must also work from outside the
  // install prefix and without any tools, model or Docker daemon present.
  const work = await mkdtemp(join(temp, 'client-'))
  const connect = (input, ...args) =>
    execFileSync(cli, ['connect', ...args], {
      input,
      cwd: work,
      encoding: 'utf8',
      timeout: 180000,
    })
  const previewArgs = ['/usr/bin/mousepad', '--auto', '--linux-image']
  assert.match(connect('\n', ...previewArgs, 'sha256:' + '0'.repeat(64)), /OPEN/)
  assert.deepEqual(await readdir(work), [])
  const request = (...args) => JSON.parse(run(temp, cli, ...args))
  const demoKit = request('app-kit', 'init', '--demo', '--out', 'app-example')
  assert.deepEqual(demoKit.verified, [])
  const kitService = request('app-kit', 'build', demoKit.root)
  assert.equal(kitService.plans.length, 4)
  const kitClient = new Client({ name: 'kit-install', version: '1' })
  try {
    const { app } = JSON.parse(await readFile(kitService.config, 'utf8')).mcpServers
    await kitClient.connect(new StdioClientTransport({ ...app, cwd: work }))
    assert.deepEqual(
      (await kitClient.listTools()).tools.map((t) => t.name),
      kitService.plans.map((p) => p.name),
    )
    const result = await kitClient.callTool({
      name: 'like_track',
      arguments: { trackId: 'item5', requestId: 'demo_install_001' },
    })
    assert.equal(result.structuredContent.status, 'approval_required')
  } finally {
    await kitClient.close()
  }
  const runAsync = async (...args) =>
    JSON.parse((await promisify(execFile)(cli, args, { cwd: temp, timeout: 60000 })).stdout)
  const image = process.env.ANY2MCP_ATSPI_IMAGE
  if (process.env.ANY2MCP_ATSPI_TEST === '1' && image) {
    const target = '/usr/bin/mousepad'
    const scope = ['--linux-image', image]
    const consoleOutput = connect('OPEN\n\n', ...previewArgs, image)
    assert.match(consoleOutput, /desktop_read/)
    const [session] = await readdir(join(work, '.any2mcp'))
    const previewPath = join(work, '.any2mcp', session, 'view')
    const preview = JSON.parse(await readFile(join(previewPath, 'report.json'), 'utf8'))
    assert.deepEqual(preview.discovery, { mode: 'operations', menus: ['Edit'] })
    assert.deepEqual(preview.actions, ['desktop_read'])
    assert.equal(preview.edit, false)
    const saved = JSON.parse(await readFile(join(previewPath, 'mcp.json'), 'utf8'))
    const [entry] = Object.values(saved.mcpServers)
    assert.equal(entry.args[0], await realpath(join(installed, 'dist', 'cli.js')))
    assert.ok(!entry.args.includes('--confirm-edit'))
    const metadata = request('analyze', target, ...scope)
    assert.deepEqual(metadata.verified, [])
    const view = request('live-desktop', target, ...scope, '--confirm-open', '--out', 'view')
    const choice = view.identity.candidates.find((c) => c.control.kind === 'multiline')
    assert.equal(view.identity.executableDigest, metadata.executableDigest)
    const report = request(
      'live-desktop',
      target,
      ...scope,
      '--confirm-open',
      '--confirm-edit',
      '--confirm-trials',
      '--approve-visible',
      view.identity.approval,
      '--allow-tool',
      choice.name,
      '--out',
      'editor-linux',
    )
    assert.deepEqual(report.actions, ['desktop_read', choice.name])
    const { mcpServers } = JSON.parse(await readFile(join(temp, 'editor-linux/mcp.json'), 'utf8'))
    const [config] = Object.values(mcpServers)
    assert.ok(config.args.includes(image))
    const client = new Client({ name: 'installed-atspi', version: pkg.version })
    try {
      await client.connect(new StdioClientTransport(config))
      const value = '第三份稿件\nNova 17'
      const reply = await client.callTool({ name: choice.name, arguments: { value } })
      assert.equal(reply.structuredContent.applied, true)
      const final = await client.callTool({ name: 'desktop_read', arguments: {} })
      assert.equal(
        final.structuredContent.controls.find((c) => c.tool === choice.name).value,
        value,
      )
    } finally {
      await client.close()
    }
  }
  const native = []
  if (process.env.ANY2MCP_NATIVE_OFFICE_APP) {
    const app = process.env.ANY2MCP_NATIVE_OFFICE_APP
    assert.deepEqual(request('analyze', app).verified, [])
    const report = request(
      'analyze',
      app,
      '--confirm-open',
      '--confirm-trials',
      '--confirm-edit',
      '--only',
      'export_odt',
      '--only',
      'export_xlsx',
      '--out',
      'writer',
    )
    assert.deepEqual(report.actions, ['native_read', 'export_odt', 'export_xlsx'])
    const review = request(
      'review-native',
      'writer',
      '--pin',
      report.pin,
      '--app',
      app,
      '--confirm-open',
      '--confirm-trials',
      '--confirm-edit',
    )
    assert.equal(review.reviewRequired, false)
    assert.deepEqual(review.unchanged, ['export_odt', 'export_xlsx'])
    assert.deepEqual(review.service, null)
    const config = JSON.parse(await readFile(join(temp, 'writer/mcp.json'), 'utf8'))
    const client = new Client({ name: 'installed-writer', version: pkg.version })
    try {
      await client.connect(new StdioClientTransport(Object.values(config.mcpServers)[0]))
      for (const [name, input, proof] of [
        ['export_odt', { text: '打包复验\nStation 72' }, 'text'],
        [
          'export_xlsx',
          {
            rows: [
              ['编号', '站点'],
              ['0014', '码头'],
            ],
          },
          'cells',
        ],
      ]) {
        const result = await client.callTool({ name, arguments: input })
        assert.equal(result.structuredContent.verified, proof)
        const file = await client.readResource({ uri: result.structuredContent.uri })
        assert.equal(
          createHash('sha256').update(Buffer.from(file.contents[0].blob, 'base64')).digest('hex'),
          result.structuredContent.sha256,
        )
        native.push(name)
      }
    } finally {
      await client.close()
    }
  }
  // No site-specific metadata is supplied to the installed generator.
  const field = 'Notes'
  await writeFile(
    join(temp, 'work.html'),
    '<label>' +
      field +
      '<input></label><button>Mirror</button><output></output><script>document.querySelector("button").onclick = ()=> document.querySelector("output").value = "You typed " + document.querySelector("input").value</script>',
  )
  const live = await runAsync(
    'live-explore',
    'work.html',
    '--confirm-open',
    '--confirm-edit',
    '--out',
    'mirror',
  )
  assert.deepEqual(live.actions, ['web_read', 'web_set_notes', 'web_press_mirror'])
  const mirrorConfig = JSON.parse(await readFile(join(temp, 'mirror/mcp.json'), 'utf8'))
  const explorer = new Client({ name: 'installed-web', version: pkg.version })
  try {
    await explorer.connect(new StdioClientTransport(Object.values(mirrorConfig.mcpServers)[0]))
    const set = await explorer.callTool({ name: 'web_set_notes', arguments: { value: 'Kite 784' } })
    assert.equal(set.structuredContent.controls[0].value, 'Kite 784')
    const shown = await explorer.callTool({ name: 'web_press_mirror', arguments: {} })
    assert.match(shown.structuredContent.text, /You typed Kite 784/)
  } finally {
    await explorer.close()
  }
  await writeFile(
    join(temp, 'rows.html'),
    '<ul><li><span>Aster</span><button>Remove</button></li><li><span>Birch</span><button>Remove</button></li><li><span>Cedar</span><button>Remove</button></li></ul><script>for (const button of document.querySelectorAll("button")) button.onclick=()=>button.parentElement.remove()</script>',
  )
  const rowReport = await runAsync(
    'live-explore',
    'rows.html',
    '--confirm-open',
    '--confirm-edit',
    '--out',
    'rows',
  )
  assert.deepEqual(rowReport.actions, ['web_read', 'web_press_remove'])
  assert.equal(rowReport.identity.actions[0].secondRow.otherRows, 2)
  const rowConfig = JSON.parse(await readFile(join(temp, 'rows/mcp.json'), 'utf8'))
  const rowClient = new Client({ name: 'installed-rows', version: pkg.version })
  try {
    await rowClient.connect(new StdioClientTransport(Object.values(rowConfig.mcpServers)[0]))
    const name = 'web_press_remove'
    assert.equal((await rowClient.callTool({ name, arguments: {} })).isError, true)
    const edited = await rowClient.callTool({ name, arguments: { row: 'Cedar' } })
    assert.equal(edited.structuredContent.otherRows, 2)
    const read = await rowClient.callTool({ name: 'web_read', arguments: {} })
    assert.deepEqual(
      read.structuredContent.controls.map((c) => c.row),
      ['Aster', 'Birch'],
    )
  } finally {
    await rowClient.close()
  }
  const dialogs = await runAsync(
    'live-explore',
    join(root, 'examples/dialogs/schedule.html'),
    '--confirm-open',
    '--confirm-edit',
    '--out',
    'dialogs',
  )
  assert.deepEqual(
    dialogs.identity.actions
      .filter((a) => a.secondDialog)
      .map((a) => a.dialogEffect)
      .sort(),
    ['unchanged', 'updated'],
  )
  const dialogConfig = JSON.parse(await readFile(join(temp, 'dialogs/mcp.json'), 'utf8'))
  const dialogClient = new Client({ name: 'installed-dialogs', version: pkg.version })
  try {
    await dialogClient.connect(new StdioClientTransport(Object.values(dialogConfig.mcpServers)[0]))
    const read = async (name, args = {}) => {
      const result = await dialogClient.callTool({ name, arguments: args })
      assert.ok(!result.isError)
      return result.structuredContent
    }
    const start = await read('web_read')
    const edit = start.controls.find((c) => c.row === '星光合唱').tool
    const modal = await read(edit, { row: '星光合唱' })
    assert.equal(modal.dialog.row, '星光合唱')
    const tool = (label) => modal.controls.find((c) => c.label === label).tool
    assert.equal((await read(edit, { row: '春日序曲' })).applied, false)
    await read(tool('负责人'), { value: '李晨' })
    const saved = await read(tool('保存'))
    assert.equal(saved.dialogEffect, 'updated')
    assert.equal(saved.otherRows, 3)
    assert.match((await read('web_read')).text, /星光合唱\s+李晨\s+主舞台/)
  } finally {
    await dialogClient.close()
  }
  // Exercise real document requests through the installed CLI. The page
  // names are the only routing configuration. Never supply a URL to MCP.
  await writeFile(
    join(temp, 'entry.html'),
    '<a href="details.html">Details</a><output></output><script>document.querySelector("output").value=localStorage.getItem("note") || "Fresh"</script>',
  )
  await writeFile(
    join(temp, 'details.html'),
    '<label>Memo<input></label><a href="entry.html">Home</a><script>document.querySelector("input").onchange=e=>localStorage.setItem("note",e.target.value)</script>',
  )
  const pageReport = await runAsync(
    'live-explore',
    'entry.html',
    '--page',
    'details.html',
    '--confirm-store',
    '--confirm-open',
    '--confirm-edit',
    '--out',
    'site',
  )
  assert.deepEqual(pageReport.actions, [
    'web_read',
    'web_open_details',
    'web_set_memo',
    'web_open_home',
  ])
  const siteConfig = JSON.parse(await readFile(join(temp, 'site/mcp.json'), 'utf8'))
  const siteClient = new Client({ name: 'installed-navigation', version: pkg.version })
  try {
    await siteClient.connect(new StdioClientTransport(Object.values(siteConfig.mcpServers)[0]))
    const run = async (name, args = {}) => {
      const response = await siteClient.callTool({ name, arguments: args })
      assert.ok(!response.isError)
      return response.structuredContent
    }
    assert.equal((await run('web_set_memo', { value: 'Other' })).applied, false)
    assert.equal((await run('web_open_details')).path, '/details.html')
    await run('web_set_memo', { value: 'Glass 85' })
    assert.deepEqual((await run('web_open_home')).navigated, {
      from: '/details.html',
      to: '/entry.html',
    })
    const final = await run('web_read')
    assert.equal(final.path, '/entry.html')
    assert.match(final.text, /Glass 85/)
  } finally {
    await siteClient.close()
  }
  const readerConfig = JSON.parse(await readFile(join(temp, 'site/read-only.mcp.json'), 'utf8'))
  const readerClient = new Client({ name: 'installed-reopen', version: pkg.version })
  try {
    await readerClient.connect(new StdioClientTransport(Object.values(readerConfig.mcpServers)[0]))
    assert.deepEqual(
      (await readerClient.listTools()).tools.map((t) => t.name),
      ['web_read'],
    )
    const result = await readerClient.callTool({ name: 'web_read', arguments: {} })
    assert.ok(!result.isError)
    assert.equal(result.structuredContent.appData.revision, 1)
    assert.match(result.structuredContent.text, /Glass 85/)
  } finally {
    await readerClient.close()
  }
  const demos = [
    ...(await readFile(join(installed, 'README.md'), 'utf8')).matchAll(
      /^```json\n([\s\S]*?)\n```$/gm,
    ),
  ]
    .map(([, json]) => JSON.parse(json))
    .filter((x) => x.name === 'find_lane')
  assert.equal(demos.length, 1)
  await writeFile(join(temp, 'lane.json'), JSON.stringify(demos[0]))
  await writeFile(join(temp, 'lanes.csv'), 'job,lane\nJ26,west\nJ48,east\nJ72,south\nJ98,north\n')
  const laneScope = ['lane.json', '--source', 'routing=lanes.csv']
  const plan = request('preview-adapt', ...laneScope)
  assert.equal(plan.sources[0].format, 'csv')
  const adapted = request(
    'adapt',
    ...laneScope,
    '--pin',
    plan.pin,
    '--confirm-samples',
    '--out',
    'lanes',
  )
  assert.equal(adapted.verification.passed, 3)
  assert.equal(adapted.adapt.pin, plan.pin)
  const laneClient = new Client({ name: 'installed-adapt', version: pkg.version })
  try {
    const config = JSON.parse(await readFile(join(temp, 'lanes/mcp.json'), 'utf8')).mcpServers
      .any2mcp
    await laneClient.connect(new StdioClientTransport({ ...config, cwd: tmpdir() }))
    assert.deepEqual(
      (await laneClient.listTools()).tools.map((t) => t.name),
      ['find_lane'],
    )
    for (const [job, lane] of [
      ['J98', 'north'],
      ['J72', 'south'],
    ]) {
      const reply = await laneClient.callTool({ name: 'find_lane', arguments: { job } })
      assert.deepEqual(reply.structuredContent, { lane })
    }
  } finally {
    await laneClient.close()
  }
  const lessonFile = join(root, 'examples/labels/lookup.json')
  const preview = request('preview-lesson', lessonFile)
  assert.equal(preview.observations.taskHoldout, 1)
  assert.ok(!JSON.stringify(preview).includes('stockCount'))
  const learned = request(
    'learn',
    lessonFile,
    '--allow-dataset',
    join(root, 'examples/labels/stock.csv'),
    '--confirm-samples',
    '--out',
    'observed',
  )
  assert.equal(learned.verification.passed, 4)
  assert.equal(learned.observations[0].keyColumn, 3)
  assert.equal(learned.observations[0].fields[0].column, 4)
  const consumer = new Client({ name: 'installed-observations', version: pkg.version })
  try {
    const config = JSON.parse(await readFile(join(temp, 'observed/mcp.json'), 'utf8')).mcpServers
      .any2mcp
    await consumer.connect(new StdioClientTransport({ ...config, cwd: tmpdir() }))
    assert.deepEqual(
      (await consumer.listTools()).tools.map((t) => t.name),
      ['product_field'],
    )
    const reply = await consumer.callTool({ name: 'product_field', arguments: { sku: 'J90' } })
    assert.deepEqual(reply.structuredContent, { field: 'productModel' })
  } finally {
    await consumer.close()
  }
  const discovered = request(
    'discover',
    join(root, 'examples/routes/find.json'),
    ...['sections.tsv', 'halls.json', 'tickets.csv'].flatMap((file) => [
      '--allow-dataset',
      join(root, 'examples/routes', file),
    ]),
    '--confirm-handoffs',
    '--confirm-samples',
    '--out',
    'routes',
  )
  assert.equal(discovered.discovery.depth, 3)
  assert.equal(discovered.discovery.observedHandoffs, 0)
  assert.equal(discovered.verification.passed, 4)
  const visitor = new Client({ name: 'installed-route', version: pkg.version })
  try {
    const config = JSON.parse(await readFile(join(temp, 'routes/mcp.json'), 'utf8')).mcpServers
      .any2mcp
    await visitor.connect(new StdioClientTransport({ ...config, cwd: tmpdir() }))
    assert.deepEqual(
      (await visitor.listTools()).tools.map((t) => t.name),
      ['locate_hall'],
    )
    const reply = await visitor.callTool({ name: 'locate_hall', arguments: { ticket: 'T94' } })
    assert.deepEqual(reply.structuredContent, { hall: '云海厅' })
  } finally {
    await visitor.close()
  }
  const stockFile = join(root, 'examples/labels/stock.csv')
  const pairRequest = JSON.parse(
    await readFile(join(root, 'examples/branches/compare.json'), 'utf8'),
  )
  pairRequest.sources[0].snapshot = createHash('sha256')
    .update(await readFile(stockFile))
    .digest('hex')
  await writeFile(join(temp, 'product.json'), JSON.stringify(pairRequest))
  const scopePreview = request('preview-discovery', 'product.json')
  assert.equal(scopePreview.sources[0].snapshot, pairRequest.sources[0].snapshot)
  assert.deepEqual(scopePreview.policy.rules, [])
  assert.doesNotMatch(JSON.stringify(scopePreview), /stockCount|A10|boxWidthCm/)
  const consent = {
    ...scopePreview.policy,
    rules: [
      { from: 'input.left', to: 1, argument: 'key' },
      { from: 'input.right', to: 1, argument: 'key' },
      { from: 1, field: 4, to: 'output.field' },
      { from: 1, field: 2, to: 'output.label' },
    ],
  }
  await writeFile(join(temp, 'allow.json'), JSON.stringify(consent))
  const branched = request(
    'discover',
    'product.json',
    '--allow-dataset',
    stockFile,
    '--flow-policy',
    'allow.json',
    '--confirm-samples',
    '--out',
    'product-graph',
  )
  assert.equal(branched.verification.passed, 4)
  assert.equal(branched.discovery.topology, 'graph')
  assert.equal(branched.discovery.flow.scope, scopePreview.scope)
  assert.equal(branched.discovery.flow.rules, 4)
  assert.equal(branched.discovery.depth, 2)
  assert.equal(branched.discovery.bindings, 1)
  assert.ok(branched.discovery.mergedOrders > 0)
  const reader = new Client({ name: 'installed-pair', version: pkg.version })
  try {
    const config = JSON.parse(await readFile(join(temp, 'product-graph/mcp.json'), 'utf8'))
      .mcpServers.any2mcp
    await reader.connect(new StdioClientTransport({ ...config, cwd: tmpdir() }))
    assert.deepEqual(
      (await reader.listTools()).tools.map((t) => t.name),
      ['product_pair'],
    )
    const reply = await reader.callTool({
      name: 'product_pair',
      arguments: { left: 'G70', right: 'J90' },
    })
    assert.deepEqual(reply.structuredContent, { field: 'unitsAvailable', label: '产品型号' })
  } finally {
    await reader.close()
  }
  const labels = await fixtures(temp)
  const scope = request('review-images', 'images.json')
  assert.equal(scope.images, 8)
  assert.equal(scope.authorization, 'none')
  assert.match(scope.sourceDigest, /^[0-9a-f]{64}$/)
  assert.ok(!JSON.stringify(scope).includes('label1'))
  let imageChecked = false
  if (process.env.ANY2MCP_RASTER_TEST === '1') {
    const samples = labels
      .slice(0, 3)
      .map(({ image, width }) => ({ input: { image }, output: { edge: width } }))
    await writeFile(join(temp, 'edges.json'), JSON.stringify(samples), { mode: 0o600, flag: 'wx' })
    const edge = request(
      'learn-image',
      'images.json',
      '--name',
      'measure',
      '--reader',
      'magick',
      '--examples',
      'edges.json',
      '--tools',
      'image-tools',
      '--confirm-images',
      '--expect-images',
      scope.sourceDigest,
    )
    assert.deepEqual(edge.fields, [{ alias: 'edge', field: 'width' }])
    const reader = request(
      'config',
      '--tools',
      'image-tools',
      '--allow-images',
      'images.json',
      '--allow-reader',
      'magick',
      '--only',
      'measure',
    ).mcpServers.any2mcp
    assert.ok(reader.args.includes('--pin'))
    const probe = new Client({ name: 'installed-image', version: pkg.version })
    try {
      await probe.connect(new StdioClientTransport({ ...reader, cwd: tmpdir() }))
      const answer = await probe.callTool({ name: 'measure', arguments: { image: 'label8' } })
      assert.deepEqual(answer.structuredContent, { edge: '298' })
      imageChecked = true
    } finally {
      await probe.close()
    }
  }
  let pythonChecked = false
  if (process.env.ANY2MCP_PYTHON_TEST === '1') {
    const file = join(root, 'examples/python/desk.py')
    const view = request('inspect-python', file)
    assert.equal(view.authorization, 'none')
    assert.ok(view.methods.some((m) => m.name === 'prorate'))
    const scope = ['--allow-python', file]
    const plan = {
      version: 1,
      tools: [
        {
          name: 'cost',
          snapshot: view.sourceDigest,
          candidates: ['prorate', 'truncate', 'next_day'],
          examples: JSON.parse(await readFile(join(root, 'examples/python/desk.json'), 'utf8')),
        },
      ],
    }
    await writeFile(join(temp, 'kit-request.json'), JSON.stringify(plan), {
      mode: 0o600,
      flag: 'wx',
    })
    const { planDigest } = request('preview-python-kit', 'kit-request.json', ...scope)
    const bundle = request(
      'learn-python-kit',
      'kit-request.json',
      ...scope,
      '--expect-plan',
      planDigest,
      '--confirm-python',
      '--out',
      'function-kit',
    )
    assert.equal(bundle.tools[0].method, 'prorate')
    const config = request(
      'config',
      '--tools',
      'function-kit',
      ...scope,
      '--allow-function',
      'cost',
      '--only',
      'cost',
      '--pin',
      bundle.pin,
    ).mcpServers.any2mcp
    const consumer = new Client({ name: 'installed-python', version: pkg.version })
    try {
      await consumer.connect(new StdioClientTransport({ ...config, cwd: tmpdir() }))
      const result = await consumer.callTool({
        name: 'cost',
        arguments: { rate: '3100', cycle: '31', activated: '21' },
      })
      assert.deepEqual(result.structuredContent, { served: '11', debit: '1100' })
      pythonChecked = true
    } finally {
      await consumer.close()
    }
  }
  let sheetChecked = false
  if (process.env.ANY2MCP_SHEET_TEST === '1') {
    const docs = await readFile(join(installed, 'README.md'), 'utf8')
    const [cases] = [...docs.matchAll(/^```json\n([\s\S]*?)\n```$/gm)]
      .map(([, data]) => JSON.parse(data))
      .filter((x) => Array.isArray(x) && x[0]?.output?.boxes)
    assert.equal(cases.length, 3)
    await writeTemplate(
      join(temp, 'template.xlsx'),
      ['Capacity', 'Units', 'Boxes'],
      [[8, 22, { formula: 'ROUNDUP(B2/A2,0)', cache: 99 }]],
    )
    await writeFile(join(temp, 'cases.json'), JSON.stringify(cases))
    const preview = request('inspect-sheet', 'template.xlsx')
    assert.deepEqual(preview.conflicts, [{ column: 'C', row: 2 }])
    const result = request(
      'learn-sheet',
      'template.xlsx',
      '--pin',
      preview.sourceDigest,
      '--name',
      'carton_count',
      '--examples',
      'cases.json',
      '--confirm-sheet',
      '--tools',
      'cartons',
    )
    assert.equal(result.training, 2)
    assert.equal(result.heldOut, 1)
    const flags = [
      '--tools',
      'cartons',
      '--allow-sheet',
      'template.xlsx',
      '--allow-sheet-tool',
      'carton_count',
      '--only',
      'carton_count',
    ]
    const input = { units: '45', size: '8' }
    assert.deepEqual(request('call', 'carton_count', JSON.stringify(input), ...flags), {
      boxes: '6',
    })
    const config = request('config', ...flags).mcpServers.any2mcp
    const client = new Client({ name: 'installed-sheet', version: pkg.version })
    try {
      await client.connect(new StdioClientTransport({ ...config, cwd: tmpdir() }))
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        ['carton_count'],
      )
      for (const [units, boxes] of [
        ['24', '3'],
        ['25', '4'],
      ]) {
        const reply = await client.callTool({
          name: 'carton_count',
          arguments: { units, size: '8' },
        })
        assert.deepEqual(reply.structuredContent, { boxes })
      }
      sheetChecked = true
    } finally {
      await client.close()
    }
  }
  const jsdocEvidence = await (async () => {
    const lib = join(root, 'node_modules/inflection/lib/inflection.js')
    const docs = request(
      'compare-jsdoc',
      lib,
      '--reference',
      join(root, 'node_modules/inflection/README.md'),
    )
    assert.deepEqual(
      docs.conflicts.map((c) => [c.sourceLine, c.referenceLine]),
      [
        [609, 76],
        [650, 140],
      ],
    )
    const preview = request('inspect-jsdoc', lib)
    assert.equal(docs.sourceDigest, preview.sourceDigest)
    const samples = [
      ['pluralize', ['child'], 'children'],
      ['inflect', ['chairs', 1], 'chair'],
    ]
    const tasks = samples.map(([method, args, expected]) => ({
      name: 'js_' + method,
      group: preview.groups.find((g) => g.method === method && g.types.length === args.length).id,
      checks: [{ args, expected }],
    }))
    await writeFile(join(temp, 'js.json'), JSON.stringify({ version: 1, tools: tasks }))
    const allow = ['--allow-export', 'pluralize', '--allow-export', 'inflect']
    const seen = request(
      'learn-jsdoc',
      lib,
      '--plan',
      'js.json',
      '--tools',
      'js',
      '--pin',
      preview.sourceDigest,
      '--confirm-jsdoc',
      ...allow,
    )
    assert.equal(seen.verified, 2)
    const jsConfig = request('config', '--tools', 'js', '--allow-jsdoc', lib, ...allow).mcpServers
      .any2mcp
    const jsClient = new Client({ name: 'installed-documentation', version: pkg.version })
    try {
      await jsClient.connect(new StdioClientTransport({ ...jsConfig, cwd: tmpdir() }))
      assert.deepEqual((await jsClient.listTools()).tools.map((t) => t.name).sort(), [
        'js_inflect',
        'js_pluralize',
      ])
      for (const [name, args, result] of [
        ['js_inflect', { arg1: 'octopus', arg2: '2' }, 'octopuses'],
        ['js_pluralize', { arg1: 'octopus' }, 'octopuses'],
        ['js_pluralize', { arg1: 'category' }, 'categories'],
        ['js_inflect', { arg1: 'box', arg2: '3' }, 'boxes'],
      ]) {
        const response = await jsClient.callTool({ name, arguments: args })
        assert.deepEqual(response.structuredContent, { result })
      }
    } finally {
      await jsClient.close()
    }
    return { documentationConflicts: docs.conflicts.length, jsdocVerified: seen.verified }
  })()
  let wizardChecked = false
  if (process.env.ANY2MCP_WIZARD_TEST === '1') {
    const print = await printWizard()
    const client = new Client({ name: 'installed-wizard', version: pkg.version })
    try {
      const report = await runAsync(
        'learn-wizard',
        print.url,
        '--tools',
        'printing',
        '--name',
        'quote',
        '--examples',
        join(root, 'examples/wizard/lesson.json'),
        '--confirm-wizard',
      )
      assert.deepEqual(report.survivors, [2, 1, 1])
      assert.equal(report.output, 1)
      assert.equal(report.candidates, 8)
      const config = request(
        'config',
        '--tools',
        'printing',
        '--allow-origin',
        print.origin,
        '--only',
        'quote',
      ).mcpServers.any2mcp
      await client.connect(new StdioClientTransport({ ...config, cwd: tmpdir() }))
      assert.deepEqual(
        (await client.listTools()).tools.map((t) => t.name),
        ['quote'],
      )
      const response = await client.callTool({
        name: 'quote',
        arguments: { paper: 'Plain', pages: '25', copies: '8' },
      })
      assert.deepEqual(response.structuredContent, { result: '984' })
      assert.deepEqual(print.audit, { reads: 2, unexpected: 0 })
      wizardChecked = true
    } finally {
      await client.close()
      await print.close()
    }
  }
  const app = await warehouse()
  try {
    const generated = await runAsync(
      'learn-json',
      app.url,
      '--name',
      'inventory',
      '--examples',
      join(root, 'examples/json/examples.json'),
      '--confirm-read',
      '--tools',
      'json',
    )
    assert.equal(generated.requests, 4)
    const result = await runAsync(
      'call',
      'inventory',
      JSON.stringify({ aisle: '北 & 南' }),
      '--tools',
      'json',
      '--allow-origin',
      app.origin,
    )
    assert.deepEqual(JSON.parse(result.rows), app.expected.get('北 & 南'))
  } finally {
    app.close()
  }
  const site = await catalogue()
  try {
    const spec = request(
      'import-spec',
      join(root, 'examples/spec/fastapi.json'),
      '--origin',
      site.origin,
      '--tools',
      'spec',
    )
    assert.equal(spec.report.summary.accepted, 2)
    const exhibit = await runAsync(
      'call',
      'exhibit_info',
      JSON.stringify({ number: '3', language: 'zh' }),
      '--tools',
      'spec',
      '--allow-origin',
      site.origin,
    )
    assert.equal(exhibit.gallery_name, '东馆')
  } finally {
    site.close()
  }
  const kit = request('learn-kit', '--out', 'tools')
  const flags = ['--tools', 'tools', '--allow-pack', 'sort', '--only', 'sort_unique']
  assert.deepEqual(
    request('call', 'sort_unique', JSON.stringify({ text: 'z\na\nz\n' }), ...flags),
    { text: 'a\nz\n' },
  )
  // Execute the lesson printed in the installed README against the installed binary.
  const studioConfig = request(
    'studio-config',
    '--workspace',
    'tasks',
    '--confirm-samples',
    ...flags,
  ).mcpServers.any2mcp_studio
  const installedReadme = await readFile(join(installed, 'README.md'), 'utf8')
  const lessons = [...installedReadme.matchAll(/^```json\n([\s\S]*?)\n```$/gm)]
    .map(([, json]) => JSON.parse(json))
    .filter((example) => example.name === 'distinct_records')
  assert.equal(lessons.length, 1, 'expected one distinct_records lesson in the installed README')
  const [lesson] = lessons
  const desk = request(
    'teacher-config',
    '--workspace',
    'recorded',
    '--confirm-samples',
    '--keep-examples',
    ...flags,
  ).mcpServers.any2mcp_teacher
  const recording = new Client({ name: 'installed-teacher', version: '1' })
  try {
    await recording.connect(new StdioClientTransport({ ...desk, cwd: tmpdir() }))
    const method = async (name, args = {}) => {
      const result = await recording.callTool({ name: 'a2m_' + name, arguments: args })
      assert.ok(!result.isError, result.content[0]?.text)
      return result.structuredContent
    }
    for (const { input } of lesson.examples.slice(0, 2)) {
      await method('begin', { input })
      const { output } = await method('step', {
        tool: 'sort_unique',
        input: { text: input.records },
      })
      await method('finish', { output: { result: output.text } })
    }
    assert.equal((await method('preview')).workflow.steps[0].args.text, 'input.records')
    const { name, pin, verification, exampleFile } = await method('publish', {
      name: 'taught_sort',
      holdout: lesson.examples[2],
    })
    assert.equal(verification.passed, 3)
    assert.equal(exampleFile, 'taught_sort.examples.json')
    const fresh = request(
      'refresh',
      join('recorded', exampleFile),
      '--bundle',
      join('recorded', name),
      '--pin',
      pin,
      '--confirm-samples',
      '--recorded',
      '--allow-pack',
      'sort',
      '--restore',
      '--out',
      'restored-teaching',
    )
    assert.equal(fresh.status, 'restored')
    assert.equal(fresh.pin, pin)
    assert.deepEqual((await method('run', { name, pin, input: { records: 'v\na\nv' } })).output, {
      result: 'a\nv\n',
    })
  } finally {
    await recording.close()
  }
  const studioClient = new Client({ name: 'installation-example', version: '1' })
  try {
    await studioClient.connect(new StdioClientTransport({ ...studioConfig, cwd: tmpdir() }))
    const { resources } = await studioClient.listResources()
    assert.equal(resources.length, 2)
    const index = await studioClient.readResource({ uri: 'any2mcp://catalog/index' })
    assert.equal(JSON.parse(index.contents[0].text).total, 1)
    assert.equal((await studioClient.listPrompts()).prompts.length, 3)
    const learned = await studioClient.callTool({ name: 'a2m_learn', arguments: lesson })
    assert.equal(learned.isError ?? false, false)
    const { name, pin, verification } = learned.structuredContent
    assert.equal(name, 'distinct_records')
    assert.equal(verification.passed, 3)
    const res = await studioClient.callTool({
      name: 'a2m_run',
      arguments: { name, pin, input: { records: 'd\nc\nd' } },
    })
    assert.deepEqual(res.structuredContent.output, { result: 'c\nd\n' })
  } finally {
    await studioClient.close()
  }
  const profiles = request('export-profiles', '--out', 'individual', ...flags)
  assert.equal(profiles.total, 1)
  const shipping = join(root, 'examples/peer/service.mjs')
  const peerFlags = [
    '--tools',
    'plugin',
    '--allow-peer',
    shipping,
    '--allow-peer-tool',
    'delivery_zone',
  ]
  const checkedPeer = request(
    'learn-peer',
    shipping,
    '--confirm-peer',
    '--operation',
    'deliveryZone',
    '--name',
    'delivery_zone',
    '--examples',
    join(root, 'examples/peer/zones.json'),
    '--tools',
    'plugin',
  )
  assert.equal(checkedPeer.heldOut, 1)
  assert.deepEqual(
    request('call', 'delivery_zone', JSON.stringify({ hall: 'H-40' }), ...peerFlags),
    { zone: 'South', days: '4' },
  )
  const config = request('config', ...flags).mcpServers.any2mcp
  assert.ok(config.args.includes('--only'))
  const result = request(
    'verify',
    join(root, 'examples/verification/local-tools.json'),
    '--tools',
    'tools',
    '--allow-pack',
    'sort',
    '--allow-pack',
    'wc',
  )
  assert.ok(result.ok)
  const groups = ['--tools', 'tools', '--allow-pack', 'sort', '--allow-pack', 'wc']
  const draft = request(
    'draft-team',
    join(root, 'examples/workflows/line-review.json'),
    '--out',
    'line-review.json',
    ...groups,
  )
  assert.equal(draft.authorization, 'none')
  const roles = Object.keys(draft.roles)
  assert.equal(roles.length, 2)
  const roleConfig = request(
    'agent-config',
    'line-review.json',
    '--role',
    roles[0],
    ...groups,
  ).mcpServers
  assert.equal(Object.values(roleConfig)[0].args.includes('wc'), false)
  assert.deepEqual(
    request(
      'call',
      'line_review',
      JSON.stringify({ text: 'z\na\nz\n' }),
      '--team',
      'line-review.json',
      ...groups,
    ),
    { uniqueLines: '2', utf8Bytes: '4' },
  )
  const profile = join(root, 'examples/filter/prettier.json')
  const training = request(
    'learn-filter',
    profile,
    '--name',
    'pretty_json',
    '--examples',
    join(root, 'examples/filter/indent.json'),
    '--confirm-filter',
    '--tools',
    'filters',
  )
  assert.equal(training.candidates, 4)
  const fresh = request(
    'call',
    'pretty_json',
    JSON.stringify({ text: '[true,42]' }),
    '--tools',
    'filters',
    '--allow-filter',
    profile,
  )
  assert.equal(fresh.text, JSON.stringify([true, 42], null, 4) + '\n')
  const scores = [
    '--tools',
    'tools',
    '--allow-pack',
    'cut',
    '--allow-pack',
    'sort',
    '--only',
    'cut_tsv_column',
    '--only',
    'sort_numeric',
  ]
  const task = join(root, 'examples/generate/scores.json')
  const batch = request(
    'generate',
    task,
    join(root, 'examples/generate/review.json'),
    '--out',
    'ranked',
    '--tools',
    'tools',
    '--allow-pack',
    'wc',
    '--allow-pack',
    'sort',
    '--allow-pack',
    'cut',
    '--confirm-samples',
  )
  const [generated, review] = batch.tasks
  assert.equal(review.verification.passed, 3)
  assert.equal(review.search.depth, 3)
  assert.equal(generated.verification.passed, 3)
  assert.equal(generated.discarded, 1)
  const { any2mcp_rank_scores: deployment, any2mcp_review_list: second } = JSON.parse(
    await readFile(join(temp, 'ranked/mcp.json'), 'utf8'),
  ).mcpServers
  const gateway = JSON.parse(await readFile(join(temp, 'ranked/gateway.json'), 'utf8')).mcpServers
    .any2mcp
  assert.ok(gateway.args.includes(batch.pin))
  const peer = new Client({ name: 'package-check', version: '1' })
  try {
    await peer.connect(new StdioClientTransport({ ...gateway, cwd: tmpdir() }))
    assert.deepEqual(
      (await peer.listTools()).tools.map((t) => t.name),
      ['rank_scores', 'review_list'],
    )
    const result = await peer.callTool({
      name: 'review_list',
      arguments: { items: 'sky\nlake\nsky' },
    })
    assert.deepEqual(result.structuredContent, { clean: 'lake\nsky\n', entries: '2', bytes: '9' })
    assert.equal(
      (await peer.callTool({ name: 'sort_unique', arguments: { text: 'A' } })).isError,
      true,
    )
  } finally {
    await peer.close()
  }
  assert.ok(!second.args.includes('cut'))
  assert.deepEqual(
    request(
      'call',
      'review_list',
      JSON.stringify({ items: '黄\n红\n黄' }),
      ...second.args.slice(2),
    ),
    { clean: '红\n黄\n', entries: '2', bytes: '8' },
  )
  assert.ok(deployment.args.includes(generated.pin))
  assert.ok(!deployment.args.includes('wc'))
  const scoped = deployment.args.slice(2)
  assert.deepEqual(
    request('call', 'rank_scores', JSON.stringify({ records: 'A\t11\nB\t2\nC\t0' }), ...scoped),
    { ascending: '0\n2\n11\n' },
  )
  assert.equal(request('verify', task, '--project', ...scoped).summary.passed, 3)
  const diagnosis = request(
    'refresh',
    task,
    '--bundle',
    'ranked/rank_scores',
    '--confirm-samples',
    '--pin',
    generated.pin,
    '--allow-pack',
    'cut',
    '--allow-pack',
    'sort',
  )
  assert.equal(diagnosis.status, 'healthy')
  assert.deepEqual(diagnosis.diagnosis.cases[0].completed, ['cut_tsv_column', 'sort_numeric'])
  const sheet = join(root, 'examples/dataset/works.csv')
  const data = request(
    'learn-dataset',
    sheet,
    '--name',
    'get_hall',
    '--column',
    '展厅代码',
    '--tools',
    'sheet',
  )
  assert.equal(data.rows, 3)
  assert.deepEqual(
    request(
      'call',
      'get_hall',
      JSON.stringify({ key: '002' }),
      '--tools',
      'sheet',
      '--allow-dataset',
      sheet,
    ),
    { value: 'H-20' },
  )
  const workbook = join(temp, 'mini.xlsx')
  await writeWorkbook(workbook, [
    ['id', 'kg'],
    ['001', 1.25],
    ['002', 2.5],
  ])
  const excel = request(
    'learn-dataset',
    workbook,
    '--key',
    'id',
    '--name',
    'lookup_mass',
    '--tools',
    'excel',
  )
  assert.equal(excel.rows, 2)
  assert.deepEqual(
    request(
      'call',
      'lookup_mass',
      JSON.stringify({ key: '002' }),
      '--tools',
      'excel',
      '--allow-dataset',
      workbook,
      '--only',
      'lookup_mass',
    ),
    { value: '2.5' },
  )
  const odsPath = join(temp, 'mini.ods')
  await writeODS(odsPath, [
    ['id', 'kg'],
    ['001', 1.25],
    ['002', 2.5],
  ])
  const ods = request(
    'learn-dataset',
    odsPath,
    '--key',
    'id',
    '--name',
    'ods_mass',
    '--tools',
    'excel',
  )
  assert.equal(ods.rows, 2)
  const pairedFiles = []
  for (const name of ['lookup_mass', 'ods_mass']) {
    const f = join(temp, name + '.json')
    const examples = [
      ['001', '002', '1.25', '2.5'],
      ['002', '001', '2.5', '1.25'],
      ['001', '001', '1.25', '1.25'],
    ].map(([left, right, x, y]) => ({ input: { left, right }, output: { x, y } }))
    await writeFile(
      f,
      JSON.stringify({
        version: 1,
        name: 'paired_' + name,
        maxSteps: 2,
        maxUsesPerTool: 2,
        sources: [{ name, kind: 'catalog' }],
        examples,
      }),
    )
    pairedFiles.push(f)
  }
  const dual = request(
    'generate',
    ...pairedFiles,
    '--confirm-samples',
    '--tools',
    'excel',
    '--allow-dataset',
    workbook,
    '--allow-dataset',
    odsPath,
    '--out',
    'pair',
    '--agree-as',
    'weight_check',
  )
  assert.equal(dual.agreement.verification.passed, 3)
  const paired = new Client({ name: 'paired-check', version: pkg.version })
  try {
    const checked = JSON.parse(await readFile(join(temp, 'pair/agreement.json'), 'utf8')).mcpServers
      .any2mcp_agreement
    await paired.connect(new StdioClientTransport({ ...checked, cwd: tmpdir() }))
    assert.deepEqual(
      (await paired.listTools()).tools.map((t) => t.name),
      ['weight_check'],
    )
    const result = await paired.callTool({
      name: 'weight_check',
      arguments: { left: '002', right: '002' },
    })
    assert.deepEqual(result.structuredContent, { x: '2.5', y: '2.5' })
  } finally {
    await paired.close()
  }
  const automatic = request(
    'generate',
    join(root, 'examples/generate/discover.json'),
    '--confirm-samples',
    '--discover',
    '--tools',
    'tools',
    '--allow-pack',
    'sort',
    '--allow-pack',
    'cut',
    '--allow-pack',
    'wc',
    '--out',
    'automatic',
  )
  assert.equal(
    automatic.pool.length,
    kit.packs
      .filter((t) => ['cut', 'wc', 'sort'].includes(t.pack))
      .reduce((n, t) => n + (t.checks ?? []).filter((c) => c.status === 'verified').length, 0),
  )
  assert.equal(automatic.verification.passed, 3)
  assert.deepEqual(
    automatic.plan.steps.map((s) => s.tool),
    ['cut_tsv_column', 'sort_numeric'],
  )
  const proposal = request(
    'synthesize',
    join(root, 'examples/synthesis/scores.json'),
    '--out',
    'scores.json',
    ...scores,
  )
  assert.equal(proposal.search.depth, 2)
  const scoreResult = request(
    'call',
    'scores',
    JSON.stringify({ text: 'A\t10\nB\t-3' }),
    '--workflow',
    'scores.json',
    ...scores,
  )
  assert.equal(scoreResult.text, '-3\n10\n')
  console.log(
    JSON.stringify(
      {
        version: pkg.version,
        sha256: pack.sha256,
        roles,
        imageChecked,
        pythonChecked,
        wizardChecked,
        sheetChecked,
        adapted: adapted.verification.passed,
        ...jsdocEvidence,
        pagedJson: true,
        openApiProjection: true,
        verifiedTools: kit.total,
        readChecks: result.summary.passed,
        installed: true,
        ...(image && process.env.ANY2MCP_ATSPI_TEST === '1' ? { atspi: true } : {}),
        native,
        liveTeaching: true,
        recordedRestore: true,
        discoveredDepth: discovered.discovery.depth,
        independentReads: branched.discovery.depth,
        reviewedRules: branched.discovery.flow.rules,
        learnedFromObservations: learned.verification.passed,
        learnedFilter: training.program,
        automaticCandidates: automatic.pool.length,
        diagnosed: diagnosis.status,
        datasetRows: data.rows,
        xlsxRows: excel.rows,
        odsRows: ods.rows,
        agreementVerified: dual.agreement.verification.passed,
        generatedTasks: batch.tasks.map((t) => t.name),
        synthesizedSteps: proposal.search.depth,
      },
      null,
      2,
    ),
  )
} finally {
  await rm(temp, { recursive: true, force: true })
}
