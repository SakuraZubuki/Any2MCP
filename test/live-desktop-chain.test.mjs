import assert from 'node:assert/strict'
import test from 'node:test'
import { z } from 'zod'
import { chainDesktop, inputSha256 } from '../dist/live/desktop-chain.js'
import { targetFields, mergeFields, splitFields } from '../dist/live/desktop-params.js'
import { hash, taskString } from '../dist/live/local.js'

const task = {
  name: 'desktop_chain_label',
  mode: 'task',
  first: 'desktop_tag',
  second: 'desktop_reverse',
}
const text = { ...task, mode: 'text', first: 'desktop_trim' }
const uri = 'live://session/export/txt'
const document = (s) => ({ uri, bytes: Buffer.byteLength(s), sha256: hash(s) })

// Model both editor layouts. A single learned transform uses the field itself,
// while a discovered service has a separate operation list.
function window(tool, mode, transform) {
  const state = { calls: [], reads: 0, exports: 0, closes: 0, transform }
  function view() {
    const value = state.text ?? ''
    const controls = [{ kind: mode === 'task' ? 'result' : 'multiline', label: 'Field', value }]
    if (mode === 'single') controls[0].tool = tool
    else controls.push({ kind: 'operation', tool, label: 'Operation' })
    return {
      title: 'Private window ' + value,
      text: value,
      controls,
      ...(state.text === undefined ? {} : { document: document(value) }),
    }
  }
  const inputSchema =
    mode === 'task'
      ? { count: z.string().regex(/^[1-9]$/), label: taskString.max(32) }
      : { value: taskString }
  return {
    state,
    identity: {},
    tools: [
      {
        name: 'desktop_read',
        mutates: false,
        description: 'Read.',
        inputSchema: {},
        async run() {
          state.reads++
          const result = view()
          state.alterRead?.(result)
          return result
        },
      },
      {
        name: tool,
        mutates: true,
        description: 'Execute ' + tool,
        inputSchema,
        async run(args) {
          state.calls.push(args)
          assert.equal(state.text, undefined)
          state.text = await state.transform(args)
          const result = {
            ...view(),
            applied: true,
            states: [hash('blank'), hash(state.text)],
            private: 'do not forward',
          }
          state.alterReply?.(result)
          return result
        },
      },
      {
        name: 'desktop_extra',
        mutates: true,
        description: 'Other',
        inputSchema: {},
        run: assert.fail,
      },
    ],
    exports: [
      {
        extension: 'txt',
        mediaType: 'text/plain',
        read() {
          state.exports++
          return Buffer.from(state.exported ?? state.text)
        },
      },
    ],
    async close() {
      state.closes++
      if (state.failClose) throw Error('private close failure')
    },
  }
}

function setup(plan = task, configure = () => {}) {
  const pairs = []
  async function connect() {
    const first = window(plan.first, plan.mode, ({ count, label, value }) =>
      plan.mode === 'task' ? label + ' 🟩 ' + count : value.trim(),
    )
    const second = window(plan.second, 'single', ({ value }) => [...value].reverse().join(''))
    const pair = { first, second }
    pairs.push(pair)
    configure(pair, pairs.length)
    return pair
  }
  return { pairs, connect }
}
const sample = { count: '3', label: '北岸' }
const bothClosed = ({ first, second }) => {
  assert.equal(first.state.closes, 1)
  assert.equal(second.state.closes, 1)
}

test('a task can receive a verified field while keeping other arguments independent', async () => {
  const target = targetFields(['count', 'label'], ['count', 'label'], 'label')
  const connect = async () => ({
    first: window(task.first, 'task', ({ count, label }) => label + count),
    second: window(task.second, 'task', ({ count, label }) => label.repeat(Number(count))),
  })
  const pair = await connect()
  const app = await chainDesktop({ ...task, target }, async () => pair)
  const run = app.tools[1]
  assert.deepEqual(Object.keys(run.inputSchema).sort(), ['count', 'label', 'then_count'])
  const args = { count: '2', label: 'A', then_count: '3' }
  for (const invalid of [sample, { ...args, then_label: 'inject' }, { ...args, then_count: '0' }])
    await assert.rejects(run.run(invalid), /CHAIN_INPUT/)
  assert.deepEqual(pair.first.state.calls, [])
  assert.equal((await run.run(args)).text, 'A2A2A2')
  assert.deepEqual(pair.first.state.calls, [{ count: '2', label: 'A' }])
  assert.deepEqual(pair.second.state.calls, [{ count: '3', label: 'A2' }])
  await app.close()
  bothClosed(pair)
  const oversized = await connect()
  const bad = await chainDesktop({ ...task, target }, async () => oversized)
  await assert.rejects(bad.tools[1].run({ ...args, label: 'A'.repeat(32) }), /CHAIN_HANDOFF/)
  assert.deepEqual(oversized.second.state.calls, [])
  bothClosed(oversized)
  for (const parameters of [{}, { count: 'count' }, { count: 'then_count', label: 'then_label' }])
    await assert.rejects(
      chainDesktop({ ...task, target: { ...target, parameters } }, connect),
      /CHAIN_FIELDS/,
    )
})

test('argument aliases are deterministic and reversible with long or overlapping names', () => {
  const long = 's'.repeat(63)
  const first = { then_count: 'A', count: 'B', label: 'C' }
  const other = { count: 'D', [long]: 'E' }
  const target = targetFields(Object.keys(first), [long, 'count', 'label'], 'label')
  assert.deepEqual(
    target,
    targetFields(Object.keys(first).reverse(), ['count', 'label', long], 'label'),
  )
  const merged = mergeFields(first, target, other)
  assert.equal(Object.keys(merged).length, 5)
  assert.ok(Object.keys(merged).every((k) => k.length <= 63))
  assert.deepEqual(splitFields(merged, target), { first, other })
  assert.throws(() => splitFields(first, target), /CHAIN_FIELDS/)
  assert.throws(() => mergeFields(first, target, { ...other, label: 'override' }), /CHAIN_FIELDS/)
  assert.throws(() => targetFields(['count'], ['label'], 'count'), /CHAIN_FIELDS/)
})

test('only the checked UTF-8 handoff reaches the editor, only its result leaves the chain', async () => {
  const { connect, pairs } = setup()
  const app = await chainDesktop(task, connect)
  const [read, run] = app.tools
  const [file] = app.exports
  assert.deepEqual(app.identity, { plan: task })
  assert.deepEqual(
    app.tools.map((t) => [t.name, t.mutates]),
    [
      ['desktop_read', false],
      [task.name, true],
    ],
  )
  assert.deepEqual(run.inputSchema, pairs[0].first.tools[1].inputSchema)
  const blank = await read.run({})
  assert.equal(blank.text, '')
  assert.equal(blank.document, undefined)
  assert.equal(blank.handoffSha256, undefined)
  assert.throws(() => file.read(), /CHAIN_MISSING/)
  const answer = await run.run(sample)
  assert.deepEqual(pairs[0].first.state.calls, [sample])
  const intermediate = '北岸 🟩 3'
  assert.deepEqual(pairs[0].second.state.calls, [{ value: intermediate }])
  const final = '3 🟩 岸北'
  assert.equal(answer.text, final)
  assert.equal(answer.applied, true)
  assert.equal(answer.controls.length, 2)
  assert.equal(answer.controls[0].kind, 'result')
  assert.equal(answer.controls[0].value, final)
  assert.equal(answer.controls[1].kind, 'operation')
  assert.equal(answer.controls[1].tool, task.name)
  assert.equal(answer.handoffSha256, hash(intermediate))
  assert.equal(answer.verification, 'chain')
  assert.match(answer.traceSha256, /^[0-9a-f]{64}$/)
  assert.deepEqual(answer.document, document(final))
  assert.doesNotMatch(JSON.stringify(answer), /北岸|Private|do not forward/)
  assert.deepEqual({ ...(await read.run({})), applied: true }, answer)
  for (const app of Object.values(pairs[0])) {
    assert.ok(app.state.reads >= 3)
    assert.ok(app.state.exports >= 2)
  }
  assert.deepEqual(file.read(), Buffer.from(final))
  await app.close()
  await app.close()
  bothClosed(pairs[0])
  assert.throws(() => file.read(), /CHAIN_MISSING/)
})

test('a known request with a different handoff is stopped before any editor write', async () => {
  const { connect, pairs } = setup()
  const inputSha = inputSha256({ label: sample.label, count: sample.count })
  const app = await chainDesktop(task, connect, [
    { inputSha256: inputSha, handoffSha256: hash('other') },
  ])
  await assert.rejects(app.tools[1].run(sample), /COMPOSE_REPLAY/)
  assert.equal(pairs[0].first.state.calls.length, 1)
  assert.deepEqual(pairs[0].second.state.calls, [])
  bothClosed(pairs[0])
})
test('schema rejection preserves the last success, every valid new edit starts with fresh apps', async () => {
  const { connect, pairs } = setup()
  const app = await chainDesktop(task, connect)
  const [read, run] = app.tools
  const [file] = app.exports
  const before = await run.run(sample)
  for (const bad of [
    {},
    { ...sample, value: 'inject' },
    { ...sample, count: '03' },
    { ...sample, count: 2 },
    { ...sample, label: 'A'.repeat(33) },
  ])
    await assert.rejects(run.run(bad), /CHAIN_INPUT/)
  await assert.rejects(read.run({ label: 'other' }), /INPUT/)
  assert.equal(pairs.length, 1)
  assert.equal(file.read().toString(), before.text)
  assert.equal((await read.run({})).handoffSha256, before.handoffSha256)
  const pending = run.run({ ...sample, count: '9' })
  assert.throws(() => file.read(), /CHAIN_MISSING/)
  await assert.rejects(read.run({}), /SESSION/)
  const result = await pending
  assert.equal(result.text, '9 🟩 岸北')
  assert.equal(pairs.length, 2)
  bothClosed(pairs[0])
  assert.equal(file.read().toString(), result.text)
  await app.close()
  bothClosed(pairs[1])
})

test('text pipelines enforce the handoff limit, preserve internal whitespace and allow an empty final export', async () => {
  const sample = '东\n\t' + '🟦'.repeat(254)
  const { connect, pairs } = setup(text, ({ second }) => {
    second.state.transform = () => ''
  })
  const app = await chainDesktop(text, connect)
  const [read, run] = app.tools
  await assert.rejects(run.run({ value: sample + '🟦' }), /CHAIN_INPUT/)
  assert.equal((await run.run({ value: ' ' + sample })).text, '')
  assert.deepEqual(pairs[0].second.state.calls, [{ value: sample }])
  assert.equal((await read.run({})).handoffSha256, hash(sample))
  assert.deepEqual(app.exports[0].read(), Buffer.alloc(0))
  await app.close()
  for (const value of ['', '🟩'.repeat(257)]) {
    const { connect, pairs } = setup(text, ({ first }) => {
      first.state.transform = () => value
    })
    const bad = await chainDesktop(text, connect)
    await assert.rejects(bad.tools[1].run({ value: 'example' }), /CHAIN_HANDOFF/)
    assert.equal(pairs[0].second.state.calls.length, 0)
    bothClosed(pairs[0])
  }
})

test('read, reply, controls and resource must agree before forwarding or reporting a result', async () => {
  for (const stage of ['first', 'second']) {
    for (const corrupt of [
      (s) => {
        s.alterReply = (v) => {
          v.applied = false
        }
      },
      (s) => {
        s.alterReply = (v) => {
          v.document.bytes++
        }
      },
      (s) => {
        s.alterRead = (v) => {
          if (v.document) v.document.sha256 = hash('unrelated')
        }
      },
      (s) => {
        s.alterRead = (v) => {
          if (v.document) v.controls[0].value = 'other'
        }
      },
      (s) => {
        s.alterRead = s.alterReply = (v) => {
          if (v.document) v.document.uri = 'invalid'
        }
      },
      (s) => {
        s.alterRead = s.alterReply = (v) => {
          if (v.document) v.document.bytes = v.text.length
        }
      },
      (s) => {
        s.exported = 'not the text'
      },
    ]) {
      const { connect, pairs } = setup(task, (pair) => corrupt(pair[stage].state))
      const app = await chainDesktop(task, connect)
      await assert.rejects(app.tools[1].run(sample), /CHAIN_READBACK/)
      assert.equal(pairs[0].first.state.calls.length, 1)
      assert.equal(pairs[0].second.state.calls.length, stage === 'second' ? 1 : 0)
      assert.throws(() => app.exports[0].read(), /CHAIN_MISSING/)
      await assert.rejects(app.tools[1].run(sample), /SESSION/)
      assert.equal(pairs.length, 1)
      bothClosed(pairs[0])
    }
  }
})

test('independent read detects later consistent-but-different results on either side', async () => {
  for (const stage of ['first', 'second']) {
    const { connect, pairs } = setup()
    const app = await chainDesktop(task, connect)
    await app.tools[1].run(sample)
    pairs[0][stage].state.text = 'other'
    await assert.rejects(app.tools[0].run({}), /CHAIN_READBACK/)
    assert.throws(() => app.exports[0].read(), /CHAIN_MISSING/)
    bothClosed(pairs[0])
  }
})

test('a change in the other window during either step blocks the handoff or final answer', async () => {
  for (const step of ['first', 'second']) {
    const { connect, pairs } = setup(task, (pair) => {
      const idle = step === 'first' ? pair.second : pair.first
      pair[step].state.transform = () => {
        idle.state.text = 'unexpected change'
        return 'observed'
      }
    })
    const app = await chainDesktop(task, connect)
    await assert.rejects(app.tools[1].run(sample), /CHAIN_READBACK/)
    assert.equal(pairs[0].second.state.calls.length, step === 'first' ? 0 : 1)
    assert.throws(() => app.exports[0].read(), /CHAIN_MISSING/)
    bothClosed(pairs[0])
  }
})

test('a changed export invalidates the session and both apps close even if one rejects', async () => {
  for (const stage of ['first', 'second']) {
    const { connect, pairs } = setup()
    const app = await chainDesktop(task, connect)
    await app.tools[1].run(sample)
    pairs[0].first.state.failClose = true
    pairs[0][stage].state.exported = 'changed'
    assert.throws(() => app.exports[0].read(), /CHAIN_READBACK/)
    await assert.rejects(app.close(), /CHAIN_CLOSE/)
    await assert.rejects(app.tools[0].run({}), /SESSION/)
    bothClosed(pairs[0])
  }
})

test('closing during the first operation prevents the second dispatch', async () => {
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  let ready
  const started = new Promise((resolve) => {
    ready = resolve
  })
  const { connect, pairs } = setup(task, ({ first }) => {
    first.state.transform = () => {
      ready()
      return gate
    }
  })
  const app = await chainDesktop(task, connect)
  const pending = app.tools[1].run(sample)
  await started
  await app.close()
  release('verified text')
  await assert.rejects(pending, /SESSION/)
  assert.equal(pairs[0].second.state.calls.length, 0)
  bothClosed(pairs[0])
})

test('failed second session never retries, re-exports an old success or echoes private errors', async () => {
  const { connect, pairs } = setup(task, ({ second }, count) => {
    if (count > 1)
      second.state.transform = () => {
        throw Error('private intermediate')
      }
  })
  const app = await chainDesktop(task, connect)
  await app.tools[1].run(sample)
  await assert.rejects(app.tools[1].run(sample), { message: 'DESKTOP_CHAIN_FAILED' })
  await assert.rejects(app.tools[0].run({}), /SESSION/)
  assert.throws(() => app.exports[0].read(), /CHAIN_MISSING/)
  assert.equal(pairs.length, 2)
  for (const pair of pairs) {
    bothClosed(pair)
    assert.equal(pair.first.state.calls.length, 1)
    assert.equal(pair.second.state.calls.length, 1)
  }
})

test('scope and initial state are checked before dispatch, including on reconnect', async () => {
  for (const alter of [
    ({ second }) => {
      second.exports = []
    },
    ({ first }) => {
      first.tools.push(first.tools[1])
    },
    ({ second }) => {
      second.tools[1].mutates = false
    },
  ]) {
    const { connect, pairs } = setup(task, alter)
    await assert.rejects(chainDesktop(task, connect), /CHAIN_SCOPE/)
    bothClosed(pairs[0])
  }
  for (const alter of [
    ({ second }) => {
      second.state.text = 'occupied'
    },
    ({ first }) => {
      first.tools[1].inputSchema.count = z.string()
    },
    ({ second }) => {
      second.state.alterRead = (v) => {
        v.controls[0].kind = 'result'
      }
    },
  ]) {
    const { connect, pairs } = setup(task, (pair, n) => {
      if (n === 2) alter(pair)
    })
    const app = await chainDesktop(task, connect)
    await app.tools[1].run(sample)
    await assert.rejects(app.tools[1].run(sample), /CHAIN_(READBACK|SCOPE)/)
    bothClosed(pairs[1])
    assert.equal(pairs[1].first.state.calls.length, 0)
  }
})
