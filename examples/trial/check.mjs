import assert from 'node:assert/strict'
import { example } from '../library/validate.mjs'

// Compare the actual request preview with the trusted fixture for each
// operation. Send one request per provider through the same UI a user sees.
export async function checkLibrary(demoLibrary, root, pin, opts) {
  const changed = (pin.startsWith('0') ? '1' : '0') + pin.slice(1)
  await assert.rejects(
    demoLibrary(root, changed, opts, async () => assert.fail('unexpected window')),
    /REVISION_CHANGED/u,
  )
  await demoLibrary(root, pin, opts, async (page) => {
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    const options = async (selector) =>
      page.locator(selector + ' option').evaluateAll((os) => os.map((o) => o.value))
    const names = await options('#task')
    const providers = (await options('#provider')).filter(Boolean)
    const preview = async () => JSON.parse(await page.textContent('#arguments'))
    assert.ok(names.length && providers.length)
    await page.fill('#query', 'does-not-exist')
    assert.deepEqual(await options('#task'), [])
    assert.ok(await page.locator('#run').isDisabled())
    assert.equal(await page.textContent('#arguments'), '')
    await page.fill('#query', '')
    for (const name of names) {
      await page.selectOption('#task', name)
      const provider = (await page.innerText('#hint')).split(' · ')[0]
      const [input] = example({ name, provider })
      assert.deepEqual(await preview(), input, name)
      for (const [k, v] of Object.entries(input)) {
        const lines = page.locator('#lines-' + k)
        if (!(await lines.count())) continue
        assert.equal(await lines.isVisible(), v.includes('\n'))
        if (v.includes('\r\n')) {
          await lines.selectOption('lf')
          assert.equal((await preview())[k], v.replaceAll('\r\n', '\n'))
          await lines.selectOption('crlf')
          assert.deepEqual(await preview(), input)
        }
      }
    }
    const seen = []
    for (const provider of providers) {
      await page.selectOption('#provider', provider)
      seen.push(...(await options('#task')))
      const name = await page.inputValue('#task')
      const [, check] = example({ provider, name })
      assert.equal(await page.textContent('#answers'), '')
      await page.click('#run')
      await page.waitForSelector('#status[data-state=success],#status[data-state=error]', {
        timeout: 125000,
      })
      assert.equal(await page.getAttribute('#status', 'data-state'), 'success', name)
      const result = await page
        .locator('#answers dd')
        .evaluateAll((rows) =>
          Object.fromEntries(rows.map((el) => [el.id.slice(7), el.textContent])),
        )
      check(result)
      console.log('Verified', provider, name)
    }
    assert.deepEqual(seen.sort(), names.sort())
    assert.deepEqual(errors, [])
    console.log('Verified', names.length, 'forms and', providers.length, 'live calls.')
  })
}
