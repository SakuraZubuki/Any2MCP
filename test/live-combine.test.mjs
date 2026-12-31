import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { json } from 'node:stream/consumers'
import test from 'node:test'
import { operate } from '../dist/live/cli.js'
import { connected } from '../dist/live/combine.js'
import { createLive } from '../dist/live/index.js'

// Each approved origin is a new, independent board. The only state is in its
// page's DOM. The second board uses a different label and insertion order.
async function board(t, title, prepend) {
  const html = `<!doctype html><meta charset="utf-8"><title>${title}</title>
    <h1>${title}</h1><label>新增条目<input type="text"></label><ul></ul>
    <script>
      const input = document.querySelector('input')
      input.onkeydown = event => {
        if (event.key !== 'Enter' || !input.value) return
        const row = document.createElement('li')
        const check = document.createElement('input')
        check.type = 'checkbox'
        const text = document.createElement('span')
        text.textContent = input.value
        row.append(check, text)
        document.querySelector('ul').${prepend ? 'prepend' : 'append'}(row)
        input.value = ''
      }
    </script>`
  const audit = { reads: 0, unexpected: 0 }
  const server = createServer((req, res) => {
    if (
      req.method !== 'GET' ||
      req.url !== '/board' ||
      req.headers.cookie ||
      req.headers.authorization
    ) {
      audit.unexpected++
      return res.writeHead(404).end()
    }
    audit.reads++
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  return { url: 'http://127.0.0.1:' + server.address().port + '/board', audit }
}

test('sharing requires explicit consent and the complete second selection before disk access', async () => {
  for (const opts of [
    { with: 'two', withPin: 'x', confirmShare: false },
    { with: 'two', withPin: 'x', confirmShare: 'yes' },
    { with: 'two', confirmShare: true },
    { withPin: 'x', confirmShare: true },
  ])
    await assert.rejects(
      connected('one', { pin: 'a', ...opts }, () => assert.fail()),
      /LIVE_CONFIRM_SHARE/,
    )
})

test(
  'two independent live web servers preserve state and enforce per-window scopes',
  { timeout: 120000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'any2mcp-two-boards-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const [inbox, archive] = await Promise.all([board(t, '收件箱', false), board(t, '归档', true)])
    const source = join(dir, 'left')
    const target = join(dir, 'right')
    const edit = { confirmOpen: true, confirmEdit: true }
    const a = await createLive('web', inbox.url, {
      ...edit,
      out: source,
      only: ['web_add', 'web_complete'],
    })
    const b = await createLive('web', archive.url, { ...edit, out: target, only: ['web_add'] })
    assert.notEqual(a.pin, b.pin)
    const opts = { ...edit, pin: a.pin, with: target, withPin: b.pin, confirmShare: true }
    const firstReads = inbox.audit.reads
    const secondReads = archive.audit.reads
    const copy = join(dir, 'copy')
    await mkdir(copy)
    await copyFile(join(source, 'live.json'), join(copy, 'live.json'))
    const link = join(dir, 'same')
    await symlink(source, link, 'dir')
    for (const same of [source, link, copy])
      await assert.rejects(
        connected(source, { ...opts, with: same, withPin: a.pin }, () => assert.fail()),
        /LIVE_DUPLICATE_APPLICATION/,
      )
    for (const key of ['pin', 'withPin'])
      await assert.rejects(
        connected(source, { ...opts, [key]: '0'.repeat(64) }, () => assert.fail()),
        /LIVE_PIN/,
      )
    await assert.rejects(
      connected(source, { ...opts, confirmEdit: false }, () => assert.fail()),
      /LIVE_CONFIRM_EDIT/,
    )
    await assert.rejects(
      connected(source, { ...opts, confirmOpen: false }, () => assert.fail()),
      /LIVE_CONFIRM_OPEN/,
    )
    assert.equal(inbox.audit.reads, firstReads)
    assert.equal(archive.audit.reads, secondReads)

    await connected(source, opts, async (peer, first, second) => {
      assert.equal(first.code, false)
      assert.equal(second.code, false)
      assert.notEqual(first.client, second.client)
      const names = async (client) => (await client.listTools()).tools.map((t) => t.name).sort()
      const expected = [
        'first_web_add',
        'first_web_complete',
        'first_web_read',
        'second_web_add',
        'second_web_read',
      ]
      assert.deepEqual(await names(peer), expected)
      assert.deepEqual(await names(first.client), ['web_add', 'web_complete', 'web_read'])
      assert.deepEqual(await names(second.client), ['web_add', 'web_read'])
      const { tools } = await peer.listTools()
      for (const tool of tools) {
        assert.match(
          tool.description,
          tool.name.startsWith('first_') ? /First application/ : /Second application/,
        )
        assert.equal(tool.annotations.readOnlyHint, tool.name.endsWith('_read'))
      }
      // A local consumer modifying its own listing cannot grant new operations.
      tools[0].name = 'second_web_complete'
      assert.deepEqual(await names(peer), expected)
      for (const name of [
        'web_add',
        'first_web_reopen',
        'second_web_complete',
        'first_second_web_add',
        'third_web_read',
      ])
        await assert.rejects(peer.callTool({ name, arguments: {} }), /LIVE_SCOPE/)
      const call = async (client, name, args = {}) => {
        const result = await client.callTool({ name, arguments: args })
        assert.ok(!result.isError, result.content[0]?.text)
        return result.structuredContent
      }
      const title = '待办 ' + randomUUID()
      await call(peer, 'first_web_add', { text: title })
      assert.deepEqual((await call(peer, 'second_web_read')).items, [])
      // Pass the first application's observed result into the second.
      const observed = (await call(peer, 'first_web_read')).items[0]
      await call(peer, 'second_web_add', { text: observed.text })
      await call(peer, 'first_web_complete', { text: observed.text })
      const left = await call(first.client, 'web_read')
      const right = await call(second.client, 'web_read')
      assert.deepEqual(left.items, [{ text: title, completed: true }])
      assert.deepEqual(right.items, [{ text: title, completed: false }])
      assert.deepEqual(await call(peer, 'first_web_read'), left)
      assert.deepEqual(await call(peer, 'second_web_read'), right)
      const image = async (window) =>
        (await window.client.readResource({ uri: 'live://session/view' })).contents[0].blob
      const [one, two] = await Promise.all([image(first), image(second)])
      assert.ok(one?.startsWith('iVBOR') && two?.startsWith('iVBOR') && one !== two)
    })

    // A new single connection sees its own original names and an empty window.
    await connected(target, { ...edit, pin: b.pin }, async (peer, first, second) => {
      assert.equal(peer, first.client)
      assert.equal(second, undefined)
      const result = await peer.callTool({ name: 'web_read', arguments: {} })
      assert.deepEqual(result.structuredContent.items, [])
    })
    assert.ok(inbox.audit.reads > firstReads && archive.audit.reads > secondReads)
    assert.equal(inbox.audit.unexpected + archive.audit.unexpected, 0)
  },
)

test(
  'two explored pages advertise callable aliases and save independent final evidence',
  { timeout: 120000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'any2mcp-two-forms-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    const ticket = 'web_set_parcel ' + randomUUID()
    const page = async (name, value, confirmEdit) => {
      const file = join(dir, name + '.html')
      await writeFile(
        file,
        `<!doctype html><meta charset="utf-8"><title>${name}</title>
          <h1>${name}</h1><label>Parcel<input type="text" value="${value}"></label>`,
      )
      const out = join(dir, name)
      const report = await createLive('explore', file, { confirmOpen: true, confirmEdit, out })
      return { out, pin: report.pin }
    }
    const left = await page('Shipping', ticket, false)
    const right = await page('Receiving', '', true)
    const options = {
      pin: left.pin,
      with: right.out,
      withPin: right.pin,
      confirmShare: true,
      confirmOpen: true,
    }
    await assert.rejects(
      connected(left.out, options, () => assert.fail()),
      /LIVE_CONFIRM_EDIT/,
    )
    // Only model decisions are simulated. Use the observed source value and
    // available destination tool from the previous two browser responses.
    let rounds = 0,
      parcel
    const endpoint = createServer(async (req, res) => {
      const body = await json(req)
      rounds++
      let decision = { answer: 'Done.' }
      if (rounds === 1) decision = { tool: 'first_web_read', input: {} }
      if (rounds === 2 || rounds === 3) {
        const data = /Observation: (.*)/.exec(body.messages.at(-1).content)?.[1]
        const control = data && JSON.parse(data).controls?.[0]
        if (rounds === 2) {
          parcel = control?.value
          decision = { tool: 'second_web_read', input: {} }
        } else {
          decision = { tool: control?.tool, input: { value: parcel } }
        }
      }
      const content = JSON.stringify(decision)
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }))
    })
    endpoint.listen(0, '127.0.0.1')
    await once(endpoint, 'listening')
    t.after(() => {
      endpoint.close()
      endpoint.closeAllConnections()
    })
    const out = join(dir, 'run')
    const result = await operate(left.out, {
      ...options,
      confirmEdit: true,
      endpoint: 'http://127.0.0.1:' + endpoint.address().port,
      model: 'test',
      goal: 'Copy Parcel from the first page to the second page.',
      maxSteps: '3',
      out,
    })
    assert.equal(rounds, 4)
    assert.deepEqual(
      result.steps.map((s) => s.tool),
      ['first_web_read', 'second_web_read', 'second_web_set_parcel'],
    )
    assert.equal(result.steps[0].output.controls[0].tool, undefined)
    assert.equal(result.steps[1].output.controls[0].tool, 'second_web_set_parcel')
    assert.equal(result.steps[2].input.value, ticket)
    assert.equal(result.steps[2].output.applied, true)
    assert.equal(result.pin, left.pin)
    assert.equal(result.withPin, right.pin)
    assert.equal(result.final.controls[0].value, ticket)
    assert.equal(result.other.controls[0].value, ticket)
    assert.equal(result.other.controls[0].tool, 'web_set_parcel')
    assert.deepEqual(JSON.parse(await readFile(join(out, 'session.json'), 'utf8')), result)
    const images = await Promise.all(
      ['page.png', 'other-page.png'].map((name) => readFile(join(out, name))),
    )
    assert.ok(images.every((bytes) => bytes.subarray(1, 4).toString() === 'PNG'))
    assert.notDeepEqual(images[0], images[1])
  },
)
