import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { copyFile, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { loadTools } from '../dist/capability.js'
import { call, withClient } from '../dist/client.js'
import { resolveGrants } from '../dist/grants.js'
import {
  describePeer,
  discoverPeer,
  isPeerIdentity,
  learnPeer,
  loadPeerSources,
  peerContract,
  runPeer,
} from '../dist/peer/index.js'

const entry = 'examples/peer/service.mjs'
const zones = 'examples/peer/zones.json'
const rows = JSON.parse(await readFile(zones, 'utf8'))
const cli = async (...args) =>
  JSON.parse((await promisify(execFile)(process.execPath, ['dist/cli.js', ...args])).stdout)
async function folder(t) {
  const root = await mkdtemp(join(tmpdir(), 'any2mcp-peer-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}
const readOnly = { allowOrigin: [], allowWrite: [] }
test('trusted peer CLI requires explicit learning and both file and alias grants for a real SDK call', async (t) => {
  const root = await folder(t)
  const file = join(root, 'copy.mjs')
  await copyFile(entry, file)
  const dir = join(root, 'tools')
  const inspect = ['discover-peer', file]
  await assert.rejects(cli(...inspect), (e) => e.stderr.includes('--confirm-peer'))
  const catalog = await cli(...inspect, '--confirm-peer')
  assert.deepEqual(catalog.summary, { supported: 2, unsupported: 1 })
  assert.equal(catalog.tools[0].name, 'deliveryZone')
  assert.deepEqual(catalog.tools[1].inputs[0].choices, ['East', 'West', 'North', 'South'])
  assert.deepEqual(catalog.tools[2], {
    name: 'legacyLabel',
    status: 'unsupported',
    reason: 'PEER_EFFECT',
  })
  const learn = [
    'learn-peer',
    file,
    '--name',
    'delivery_zone',
    '--operation',
    'deliveryZone',
    '--examples',
    zones,
    '--tools',
    dir,
  ]
  await assert.rejects(cli(...learn), (e) => e.stderr.includes('--confirm-peer'))
  const report = await cli(...learn, '--confirm-peer')
  assert.equal(report.sourceDigest, catalog.sourceDigest)
  assert.equal(report.training, 2)
  assert.equal(report.heldOut, 1)
  const stored = await readFile(report.file, 'utf8')
  assert.doesNotMatch(stored, /H-10|H-30|copy\.mjs|node_modules|legacyLabel|import .* from/)
  assert.equal(stored.includes(root), false)
  const tools = await loadTools(dir)
  const tool = tools[0]
  const c = tool.contract
  assert.equal(tool.origin, 'plugin:mcp')
  assert.equal(tool.path, '/delivery_zone')
  assert.equal(c.operation, 'deliveryZone')
  assert.deepEqual(c.server, catalog.server)
  assert.match(c.schemaDigest, /^[a-f0-9]{64}$/)
  assert.ok(isPeerIdentity('delivery_zone', tool.path, c))
  assert.ok(!isPeerIdentity('deliveryZone', tool.path, c))
  assert.ok(!isPeerIdentity('delivery_zone', '/other', c))
  assert.match(describePeer(c), /museum-logistics/)
  for (const grants of [
    {},
    { allowPeer: [file] },
    { allowPeerTool: ['delivery_zone'] },
    { allowPeer: [file], allowPeerTool: ['deliveryZone'] },
  ]) {
    const resolved = await resolveGrants({ ...readOnly, ...grants })
    assert.deepEqual(resolved.authorize(tools), [])
  }
  const policy = {
    ...readOnly,
    allowPeer: [file],
    allowPeerTool: ['delivery_zone'],
    only: ['delivery_zone'],
  }
  await withClient(dir, policy, async (client) => {
    const list = (await client.listTools()).tools
    assert.deepEqual(
      list.map((t) => t.name),
      ['delivery_zone'],
    )
    assert.equal(list[0].annotations.readOnlyHint, true)
    assert.deepEqual(await call(client, 'delivery_zone', { hall: 'H-40' }), {
      zone: 'South',
      days: '4',
    })
    await assert.rejects(call(client, 'delivery_zone', { hall: 'H-40', operation: 'legacyLabel' }))
    await assert.rejects(call(client, 'delivery_zone', { hall: 'H-99' }), /PEER_RESULT/)
    await writeFile(file, (await readFile(entry, 'utf8')) + '\n')
    await assert.rejects(call(client, 'delivery_zone', { hall: 'H-40' }), /PEER_CHANGED/)
    await rm(file)
    await assert.rejects(call(client, 'delivery_zone', { hall: 'H-40' }), /PEER_CHANGED/)
  })
})

test('source resolution hashes reviewed regular files without starting any service', async (t) => {
  const root = await folder(t)
  assert.deepEqual(await loadPeerSources([]), new Map())
  assert.deepEqual(await loadPeerSources(), new Map())
  const file = join(root, 'offline.mjs')
  await writeFile(file, 'throw new Error("MUST_NOT_APPEAR")')
  const grants = await loadPeerSources([file])
  assert.equal(grants.size, 1)
  await assert.rejects(discoverPeer(file), { message: 'PEER_UNAVAILABLE' })
  await assert.rejects(loadPeerSources([file, file]), /PEER_DUPLICATE_SOURCE/)
  await assert.rejects(loadPeerSources([root, zones]), /PEER_SOURCE/)
  await assert.rejects(discoverPeer(zones), /PEER_SOURCE/)
  await writeFile(file, Buffer.alloc(256 * 1024 + 1))
  await assert.rejects(discoverPeer(file), /PEER_SOURCE/)
  if (process.platform !== 'win32') {
    const link = join(root, 'linked.mjs')
    await symlink(file, link)
    await assert.rejects(discoverPeer(link), /PEER_SOURCE/)
  }
  await writeFile(join(root, 'helper.mjs'), 'export const value=1')
  for (const module of ['./helper.mjs', 'node:fs', 'node:http']) {
    await writeFile(file, "import '" + module + "'\n" + (await readFile(entry, 'utf8')))
    await assert.rejects(discoverPeer(file), { message: 'PEER_UNAVAILABLE' })
  }
})

test('learning requires distinct demonstrations, a held-out match and the chosen closed read-only tool', async (t) => {
  await assert.rejects(learnPeer(entry, 'legacyLabel', 'label', rows), /PEER_EFFECT/)
  await assert.rejects(learnPeer(entry, 'notFound', 'label', rows), /PEER_REMOVED/)
  await assert.rejects(learnPeer(entry, 'deliveryZone', 'shell', rows), /PEER_NAME/)
  for (const examples of [
    rows.slice(1),
    [...rows, rows[0]],
    [rows[0], { input: { hall: 'H-20' }, output: rows[0].output }, rows[2]],
    [...rows.slice(0, 2), { ...rows[2], input: { hall: 'H-30', url: 'not allowed' } }],
  ])
    await assert.rejects(learnPeer(entry, 'deliveryZone', 'zone', examples), /PEER_EXAMPLES/)
  const changed = structuredClone(rows)
  changed[0].output.days = '4'
  await assert.rejects(learnPeer(entry, 'deliveryZone', 'zone', changed), /PEER_TRAINING_FAILED/)
  changed[0].output.days = '1'
  changed[2].output.days = '4'
  const root = await folder(t)
  const file = join(root, 'mismatch.json')
  await writeFile(file, JSON.stringify(changed))
  await assert.rejects(
    cli(
      'learn-peer',
      entry,
      '--name',
      'zone',
      '--operation',
      'deliveryZone',
      '--confirm-peer',
      '--examples',
      file,
      '--tools',
      join(root, 'tools'),
    ),
    (e) => e.stderr.trim() === 'PEER_HOLDOUT_FAILED' && e.stdout === '',
  )
  assert.deepEqual(await readdir(root), ['mismatch.json'])
})

// Exercise protocol edge cases with the SDK's low-level Server. Synthetic
// inputs indicate the response shape. A third call in one process is invalid
// so a successful holdout proves that training and verification were isolated.
const fixture = `import {Server} from '@modelcontextprotocol/sdk/server/index.js'
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js'
import {ListToolsRequestSchema,CallToolRequestSchema} from '@modelcontextprotocol/sdk/types.js'
if(typeof process!=='undefined'||typeof fetch!=='undefined'||typeof require!=='undefined')throw new Error()
const server=new Server({name:'labels',version:'1.2.3'},{capabilities:{tools:{}},instructions:'DO_NOT_RELAY'})
const shape={type:'object',properties:{word:{type:'string',minLength:1,maxLength:18,description:'DO_NOT_RELAY'}},required:['word'],additionalProperties:false}
const annotations={readOnlyHint:true,destructiveHint:false,openWorldHint:false}
const tool={name:'upperLabel',description:'DO_NOT_RELAY',annotations,inputSchema:shape,outputSchema:shape}
let change='',count=0
server.setRequestHandler(ListToolsRequestSchema,({params})=>{
  if(change==='removed')return {tools:[]}
  if(change==='changed')return {tools:[{...tool,inputSchema:{...shape,properties:{word:{type:'string',maxLength:12}}}}]}
  if(params?.cursor==='tail')return {tools:[
    {...tool,name:'unsafeWorld',annotations:{...annotations,openWorldHint:true}},
    {...tool,name:'unsafeEffect',annotations:{...annotations,destructiveHint:true}},
    {...tool,name:'unsureEffect',annotations:{...annotations,readOnlyHint:false}},
    {...tool,name:'optionalField',inputSchema:{...shape,required:[]}},
    {...tool,name:'extraAllowed',outputSchema:{...shape,additionalProperties:true}},
    {...tool,name:'badSchema',outputSchema:{...shape,properties:{word:{type:'integer'}}}},
    {...tool,name:'textOnly',outputSchema:undefined},
    {...tool,name:'getToken'},
  ]}
  return {tools:[tool],nextCursor:'tail'}
})
server.setRequestHandler(CallToolRequestSchema,async ({params})=>{
  if(params.name!=='upperLabel'||++count>2)throw new Error('unexpected method or stale process')
  const input=params.arguments.word
  const value={word:input.toUpperCase()}
  change=input
  if(input==='timeout')return new Promise(()=>{})
  if(input==='extra')value.unexpected='DO_NOT_RELAY'
  if(input==='missing')delete value.word
  if(input==='number')value.word=1
  if(input==='large')value.word='x'.repeat(19)
  if(input==='mismatch')return {content:[{type:'text',text:'DO_NOT_RELAY'}],structuredContent:value}
  if(input==='unstructured')return {content:[{type:'text',text:'DO_NOT_RELAY'}]}
  return {content:[],structuredContent:value,isError:input==='error'}
})
await server.connect(new StdioServerTransport())`
async function labels(t) {
  const root = await folder(t)
  const file = join(root, 'labels.mjs')
  await writeFile(file, fixture)
  const samples = ['oak', 'elm', 'fir'].map((word) => ({
    input: { word },
    output: { word: word.toUpperCase() },
  }))
  const { contract } = await learnPeer(file, 'upperLabel', 'label', samples)
  return { file, contract, grants: await loadPeerSources([file]) }
}

test('discovery handles paginated SDK listings without forwarding instructions, resolves a fresh holdout and rejects drift', async (t) => {
  const { file, contract, grants } = await labels(t)
  const report = await discoverPeer(file)
  assert.deepEqual(report.summary, { supported: 1, unsupported: 8 })
  assert.doesNotMatch(
    JSON.stringify({ contract, report, description: describePeer(contract) }),
    /DO_NOT_RELAY|oak|elm|fir/,
  )
  for (const reason of ['PEER_EFFECT', 'PEER_SCHEMA', 'PEER_RESTRICTED_NAME'])
    assert.ok(report.tools.some((tool) => tool.reason === reason))
  const args = { word: 'maple' }
  assert.deepEqual(await runPeer(contract, args, grants), { word: 'MAPLE' })
  await assert.rejects(runPeer(contract, args, new Map()), /PEER_NOT_APPROVED/)
  for (const patch of [
    { command: 'not accepted' },
    { source: file },
    { url: 'not accepted' },
    { operation: 'getToken' },
    { heldOut: 0 },
    { args: [] },
  ]) {
    assert.equal(peerContract.safeParse({ ...contract, ...patch }).success, false)
    await assert.rejects(runPeer({ ...contract, ...patch }, args, grants), /PEER_CONTRACT/)
  }
  for (const patch of [
    { server: { ...contract.server, version: '2.0.0' } },
    { server: { ...contract.server, name: 'another' } },
    { schemaDigest: '0'.repeat(64) },
    { inputs: [{ ...contract.inputs[0], max: 10 }] },
    { outputs: [{ ...contract.outputs[0], name: 'altered' }] },
  ])
    await assert.rejects(runPeer({ ...contract, ...patch }, args, grants), /PEER_CHANGED/)
  await assert.rejects(runPeer({ ...contract, operation: 'absent' }, args, grants), /PEER_REMOVED/)
  await assert.rejects(runPeer(contract, { word: 'changed' }, grants), /PEER_CHANGED/)
  await assert.rejects(runPeer(contract, { word: 'removed' }, grants), /PEER_REMOVED/)
})

test('peer rejects untrusted inputs, bad structured responses, inconsistent fallback text and stalled calls', async (t) => {
  const { contract, grants } = await labels(t)
  for (const input of [
    { word: 'http://127.0.0.1' },
    { word: '/input' },
    { word: 'x', args: {} },
    { word: 7 },
    { word: 'x'.repeat(19) },
    {},
  ]) {
    await assert.rejects(runPeer(contract, input, grants), /PEER_INPUT/)
  }
  for (const word of ['extra', 'missing', 'number', 'large', 'mismatch', 'unstructured', 'error']) {
    await assert.rejects(runPeer(contract, { word }, grants), { message: 'PEER_RESULT' }, word)
  }
  await assert.rejects(runPeer(contract, { word: 'timeout' }, grants), { message: 'PEER_TIMEOUT' })
  assert.deepEqual(await runPeer(contract, { word: 'cedar' }, grants), { word: 'CEDAR' })
})
