import assert from 'node:assert/strict'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { learnedLab, demonstration } from './demo.mjs'
import { withClient, call } from '../dist/client.js'
import { teamRuntime } from '../dist/team/index.js'

const file = fileURLToPath(new URL('./teams/reading-note.json', import.meta.url))
const { dir, apps, policy, cleanup } = await learnedLab()
try {
  const grants = { ...policy, writeJournal: join(dir, 'journal') }
  const review = await teamRuntime(dir, grants, file)
  try {
    console.log('Approved role handoffs', review.review.roles)
    assert.deepEqual(
      (await apps.read()).map((n) => n.title),
      [demonstration],
    )
  } finally {
    await review.server.close().finally(review.stop)
  }
  const options = { ...grants, team: file, pin: review.pin }
  const inputs = ['图论', '工作流']
  for (const [i, topic] of [...inputs, inputs[0]].entries()) {
    const requestId = 'note-request-2026-' + (i % 2)
    await withClient(dir, options, async (client) => {
      const { tools } = await client.listTools()
      assert.deepEqual(
        tools.map((t) => t.name),
        ['reading_note'],
      )
      const response = await call(client, 'reading_note', { topic, requestId })
      assert.deepEqual(response, {
        confirmed: 'Reading · ' + topic,
        delivery: i === 2 ? 'prior_confirmation' : 'submitted',
      })
      console.log('reading_note', response)
    })
  }
  assert.deepEqual(
    (await apps.read()).map((n) => n.title),
    [demonstration, ...inputs.map((x) => 'Reading · ' + x)],
  )
  console.log('PASS: two fresh writes across roles, one replay, two new persisted notes.')
} finally {
  await cleanup()
}
