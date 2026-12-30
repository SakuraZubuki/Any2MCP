import test from 'node:test'
import { upgrade } from '../examples/upgrade/demo.mjs'

test('preserve a repeated lookup and relocate a demonstrated calculator after independent controls move', async () => {
  await upgrade()
})
