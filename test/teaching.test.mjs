import test from 'node:test'
import assert from 'node:assert/strict'
import { lab } from '../examples/lab.mjs'
import { launch, teach, submit } from '../dist/browser.js'

const form = `<!doctype html><meta charset="utf-8">
<form aria-label="Schedule Talk">
<label>Speaker <input required name="speaker"></label>
<label>Topic <input required name="topic"></label>
<button>Schedule</button>
</form>
<output aria-label="Scheduled speaker"></output>
<script>
document.querySelector('form').onsubmit=event=>{
 event.preventDefault()
 document.querySelector('output').textContent=event.target.elements.namedItem('speaker').value
}
</script>`

const show = (speaker, topic) => async (page) => {
  await page.getByLabel('Speaker', { exact: true }).fill(speaker)
  await page.getByLabel('Topic').fill(topic)
  await page.getByRole('button', { name: 'Schedule' }).click()
}

test('learn a previously unknown two-field form without labels from the CLI', async (t) => {
  const apps = await lab()
  t.after(() => apps.close())
  const browser = await launch()
  t.after(() => browser.close())
  const request = { url: apps.notebook }
  apps.state.html = form
  const tool = await teach(browser, request, show('Mira', 'Procedural design'))
  assert.equal(tool.name, 'schedule_talk')
  assert.equal(tool.contract.match, 'speaker')
  assert.deepEqual(
    tool.contract.inputs.map((i) => i.name),
    ['speaker', 'topic'],
  )
  assert.doesNotMatch(JSON.stringify(tool), /Mira|Procedural design/)
  assert.deepEqual(await submit(browser, tool, { speaker: 'Lucia', topic: 'Robotics' }), {
    confirmed: 'Lucia',
  })
  await t.test('ambiguity requires an explicit match', async () => {
    await assert.rejects(teach(browser, request, show('Same', 'Same')), /Ambiguous/)
    const resolved = await teach(
      browser,
      { ...request, match: 'topic', name: 'schedule' },
      show('Same', 'Same'),
    )
    assert.equal(resolved.contract.match, 'topic')
    await assert.rejects(
      submit(browser, resolved, { speaker: 'Lucia', topic: 'Math' }, 200),
      /OUTCOME_UNKNOWN/,
    )
  })
  await t.test('control role, action URL and field meaning changes stop execution', async () => {
    for (const modified of [
      form.replace('Speaker <', 'Author <'),
      form.replace('<form ', '<form action="/other" '),
      form.replace('name="speaker"', 'type="password" name="speaker"'),
    ]) {
      apps.state.html = modified
      await assert.rejects(
        submit(browser, tool, { speaker: 'Example', topic: 'Demo' }),
        /PRECONDITION_FAILED/,
      )
    }
  })
  await t.test('reject sensitive inputs before requesting a demonstration', async () => {
    apps.state.html = form.replace('name="speaker"', 'type="password" name="speaker"')
    let called = false
    await assert.rejects(
      teach(browser, request, async () => {
        called = true
      }),
      /labelled/,
    )
    assert.equal(called, false)
  })
})
