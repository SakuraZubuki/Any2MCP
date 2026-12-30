import test from 'node:test'
import assert from 'node:assert/strict'
import { bookDemo } from '../examples/library.mjs'

test(
  'live table to protected write via suggested multi-output edge and a restarted MCP service',
  { timeout: 90000 },
  async () => {
    const result = await bookDemo()
    assert.deepEqual(result.deliveries, ['submitted', 'prior_confirmation', 'submitted'])
    assert.equal(result.newNotes.length, 2)
  },
)
