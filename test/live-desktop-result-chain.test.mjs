import assert from 'node:assert/strict'
import test from 'node:test'
import { bindResultDocument, chainDesktop, inputSha256 } from '../dist/live/desktop-chain.js'
import { tryResults } from '../dist/live/desktop-result-discovery.js'
import { documentView, stateStamp } from '../dist/live/desktop-state.js'
import { hash, taskString } from '../dist/live/local.js'

const writer = 'desktop_set_document'
const uri = 'live://session/export/txt'
const draft = {
  title: 'Draft',
  text: '',
  controls: [{ kind: 'multiline', label: 'Body', tool: writer, value: '' }],
}
const blank = stateStamp(documentView.parse(draft))
const plan = {
  mode: 'task',
  name: 'desktop_report',
  first: 'desktop_format',
  second: writer,
  document: { blank, approval: hash('review') },
}
const file = (text) => ({ uri, bytes: Buffer.byteLength(text), sha256: hash(text) })
const sample = { label: '東京 🟩' }

function window(view, name, inputSchema, change) {
  const app = {
    identity: {},
    view,
    calls: [],
    closed: 0,
    async close() {
      app.closed++
    },
    tools: [
      {
        name: 'desktop_read',
        description: 'Read',
        inputSchema: {},
        mutates: false,
        async run() {
          app.onRead?.()
          return structuredClone(view)
        },
      },
      {
        name,
        description: 'Run ' + name,
        inputSchema,
        mutates: true,
        async run(input) {
          app.calls.push(input)
          const evidence = change(view, input)
          const reply = { ...structuredClone(view), applied: true, ...evidence }
          app.onReply?.(reply)
          return reply
        },
      },
    ],
  }
  return app
}

function windows(mode = 'task') {
  const task = mode === 'task'
  const controls = task
    ? [
        { kind: 'result', label: 'Value', value: '' },
        { kind: 'operation', label: 'Format', tool: plan.first },
      ]
    : [{ kind: 'multiline', label: 'Input', tool: plan.first, value: '' }]
  const first = window(
    { title: 'Source', text: '', controls },
    plan.first,
    task ? { label: taskString } : { value: taskString },
    (view, input) => {
      const text = task ? '  ' + input.label + '\nLine 2\n' : input.value.toUpperCase()
      view.controls[0].value = view.text = text
      view.document = file(text)
      return { states: [hash('start'), hash('step'), hash(text)] }
    },
  )
  first.exports = [
    {
      extension: 'txt',
      mediaType: 'text/plain',
      read: () => Buffer.from(first.view.text),
    },
  ]
  // The recipient has no export. Its sole source of text is the document control.
  const second = window(
    structuredClone(draft),
    writer,
    { value: taskString },
    (view, { value }) => {
      view.title = 'Modified draft'
      view.controls[0].value = value
    },
  )
  return { first, second }
}

function closed({ first, second }) {
  assert.deepEqual([first.closed, second.closed], [1, 1])
}

test('result discovery checks both fresh drafts and output digests before writing', async () => {
  const { document, ...operation } = plan
  const samples = [sample, { label: 'new' }].map((input) => ({
    input,
    outputSha256: hash('  ' + input.label + '\nLine 2\n'),
  }))
  const choice = {
    plan: operation,
    approval: document.approval,
    pins: [hash('a'), hash('b')],
    samples,
  }
  const mismatch = windows()
  const wrong = [{ ...samples[0], outputSha256: hash('different') }, samples[1]]
  await assert.rejects(
    tryResults({ ...choice, samples: wrong }, async () => mismatch),
    /COMPOSE_REPLAY/,
  )
  assert.equal(mismatch.first.calls.length, 1)
  assert.deepEqual(mismatch.second.calls, [])
  closed(mismatch)

  const prior = windows(),
    changed = windows()
  changed.second.view.title = 'Another draft'
  const queue = [prior, changed]
  await assert.rejects(
    tryResults(choice, async () => queue.shift()),
    /COMPOSE_PROOF/,
  )
  assert.deepEqual(changed.second.calls, [])
  closed(prior)
  closed(changed)

  const pairs = []
  const learned = await tryResults(choice, async () => {
    const pair = windows()
    pairs.push(pair)
    return pair
  })
  assert.deepEqual(learned.document, document)
  assert.equal(pairs.length, 2)
  assert.equal(learned.trials.length, 2)
  const witnesses = learned.trials.map((t, i) => {
    closed(pairs[i])
    assert.deepEqual(pairs[i].second.calls, [{ value: t.output }])
    assert.equal(hash(t.output), samples[i].outputSha256)
    return {
      digest: t.digest,
      traceSha256: t.traceSha256,
      inputSha256: inputSha256(t.input),
      handoffSha256: hash(t.handoff),
      outputSha256: hash(t.output),
    }
  })
  const replay = await chainDesktop(plan, async () => windows(), witnesses)
  for (const { input, outputSha256 } of samples)
    assert.equal(hash((await replay.tools[1].run(input)).text), outputSha256)
  await replay.close()
})

test('a document accepts only a fresh result and reads back the single approved field', async () => {
  const { first, second } = windows()
  const b = bindResultDocument(first, second, 'task', plan.first, writer, blank)
  await b.first.blank()
  await b.second.blank()
  const { text } = await b.first.run(sample)
  for (const input of [{}, { value: text.trim() }, { value: text, extra: true }])
    await assert.rejects(b.second.run(input), /CHAIN_HANDOFF/)
  assert.deepEqual(second.calls, [])
  const result = await b.second.run({ value: text })
  assert.equal(result.text, text)
  assert.deepEqual(result.output.states, [blank, stateStamp(documentView.parse(second.view))])
  assert.deepEqual(b.second.file.read(), Buffer.from(text))
  await assert.rejects(b.second.run({ value: text }), /CHAIN_READBACK/)
  assert.deepEqual(second.calls, [{ value: text }])
})

test('task and text outputs reach fresh documents verbatim, including UTF-8 and whitespace', async () => {
  for (const mode of ['task', 'text']) {
    const pairs = []
    const app = await chainDesktop({ ...plan, mode }, async () => {
      const pair = windows(mode)
      pairs.push(pair)
      return pair
    })
    const [read, run] = app.tools
    assert.deepEqual(
      app.tools.map((t) => t.name),
      ['desktop_read', plan.name],
    )
    assert.equal((await read.run({})).text, '')
    assert.throws(() => app.exports[0].read(), /CHAIN_MISSING/)
    const task = mode === 'task'
    await assert.rejects(run.run({ label: 'A', value: 'injected' }), /CHAIN_INPUT/)
    assert.deepEqual(pairs[0].first.calls, [])
    for (const word of ['café 🟩', '北京\nnext']) {
      const args = task ? { label: word } : { value: word }
      const text = task ? '  ' + word + '\nLine 2\n' : word.toUpperCase()
      const { applied, ...result } = await run.run(args)
      assert.equal(applied, true)
      assert.deepEqual(pairs.at(-1).second.calls, [{ value: text }])
      assert.equal(result.text, text)
      assert.equal(result.handoffSha256, hash(text))
      assert.deepEqual(result.document, file(text))
      assert.deepEqual(await read.run({}), result)
      assert.deepEqual(app.exports[0].read(), Buffer.from(text))
    }
    assert.equal(pairs.length, 2)
    closed(pairs[0])
    await app.close()
    closed(pairs[1])
  }
})

test('document plans reject target arguments, state mode, and additional editor tools', async () => {
  for (const change of [
    { target: { field: 'value', parameters: {} } },
    { mode: 'state', state: { start: blank, blank, fields: [{ tool: writer, parameter: 'a' }] } },
    { document: { blank } },
    { second: 'desktop_replace' },
  ])
    await assert.rejects(chainDesktop({ ...plan, ...change }, assert.fail), /CHAIN_SCOPE/)
  const pair = windows()
  pair.second.tools.push(pair.first.tools[1])
  await assert.rejects(
    chainDesktop(plan, async () => pair),
    /CHAIN_SCOPE/,
  )
  closed(pair)
})

test('source and blank destination are checked again before dispatch', async () => {
  for (const change of [
    ({ first }) => {
      first.view.text = first.view.controls[0].value = 'Another result'
      first.view.document = file(first.view.text)
    },
    ({ first }) => {
      first.view.title = 'Different source'
    },
    ({ first }) => {
      first.exports[0].read = () => Buffer.from('wrong bytes')
    },
    ({ second }) => {
      second.view.controls[0].value = 'Occupied'
    },
    ({ second }) => {
      second.view.controls[0].tool = 'desktop_set_other'
    },
  ]) {
    const pair = windows()
    const app = await chainDesktop(plan, async () => pair)
    // Drift after the producer returned and its initial readback succeeded.
    pair.second.onRead = () => {
      if (pair.first.calls.length) change(pair)
    }
    await assert.rejects(app.tools[1].run(sample), /CHAIN_READBACK/)
    assert.deepEqual(pair.second.calls, [])
    assert.throws(() => app.exports[0].read(), /CHAIN_MISSING/)
    closed(pair)
  }
})

test('a failed second handoff closes both windows and invalidates the old export', async () => {
  for (const change of [
    ({ first }) => {
      first.view.text = 'Changed'
    },
    ({ second }) => {
      second.view.controls[0].value = 'Wrong document text'
    },
    (_, reply) => {
      reply.applied = false
    },
  ]) {
    const original = windows(),
      replacement = windows()
    const pairs = [original, replacement]
    const app = await chainDesktop(plan, async () => pairs.shift())
    await app.tools[1].run(sample)
    assert.ok(app.exports[0].read().length)
    replacement.second.onReply = (reply) => change(replacement, reply)
    await assert.rejects(app.tools[1].run({ label: 'new' }), /CHAIN_READBACK/)
    assert.equal(replacement.second.calls.length, 1)
    await assert.rejects(app.tools[0].run({}), /SESSION/)
    assert.throws(() => app.exports[0].read(), /CHAIN_MISSING/)
    closed(original)
    closed(replacement)
  }
})
