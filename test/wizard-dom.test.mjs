import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { launch } from '../dist/browser.js'
import { WidgetFailure, withPage } from '../dist/widget/page.js'
import { readStage, playStage } from '../dist/wizard/dom.js'

let browser
before(async () => {
  browser = await launch()
})
after(async () => browser?.close())
const session = (html, work = readStage) =>
  withPage(
    browser,
    {
      url: 'http://127.0.0.1:17899/calculator',
      html: '<!doctype html><meta charset="utf-8">' + html,
    },
    work,
  )
const failure = (code) => (err) => err instanceof WidgetFailure && err.message === code

const panels = `
<section hidden>
  <label>Length <input type="number" min="1" max="10" step="0.5"></label>
  <input aria-label="Mark" minlength="2" maxlength="6">
  <label>Pieces<select><option value="" disabled selected>Choose</option>
    <option value="1">One</option><option value="2">Two</option></select></label>
  <button type="button">Reset</button><button type="button">Compute</button>
  <output aria-label="Echo"></output>
</section>
<section><button type="button">Open</button></section>
<section hidden><output aria-label="Total"></output><span role="status" aria-label="Mark"></span></section>
<script>
  const [inputs,menu,done] = document.querySelectorAll('section')
  menu.querySelector('button').onclick = () => {
    menu.hidden = true
    setTimeout(() => {inputs.hidden=false}, 90)
  }
  const [lengthField,mark] = inputs.querySelectorAll('input')
  mark.oninput=()=>{inputs.querySelector('output').value=mark.value}
  inputs.querySelectorAll('button')[1].onclick = () => {
    setTimeout(()=>{
      inputs.hidden=true
      done.querySelector('output').value=lengthField.value*inputs.querySelector('select').value
      done.querySelector('span').textContent=mark.value
      done.hidden=false
    }, 145)
  }
</script>`
test('menu, two delayed hidden-panel changes, visible ordinals and native string results', async () => {
  const { start, entry, end } = await session(panels, async (page) => {
    const start = await readStage(page)
    const entry = await playStage(page, start, [], 0)
    const end = await playStage(page, entry, ['3.5', '桔蓝', '2'], 1)
    return { start, entry, end }
  })
  assert.deepEqual(start.fields, [])
  assert.equal(start.buttons, 1)
  assert.deepEqual(entry.fields, [
    { kind: 'number', choices: [] },
    { kind: 'text', choices: [] },
    { kind: 'select', choices: ['1', '2'] },
  ])
  assert.equal(entry.buttons, 2)
  assert.deepEqual(entry.displays, [''])
  assert.equal(end.buttons, 0)
  assert.deepEqual(end.fields, [])
  assert.deepEqual(end.displays, ['7', '桔蓝'])
  assert.match(end.digest, /^[0-9a-f]{64}$/)
  assert.equal(new Set([start.digest, entry.digest, end.digest]).size, 3)
})

const calculator = `<label>Parcel count<input type="number" min="1" max="8" step="2"></label>
<select aria-label="Size"><option>Small</option><option>Large</option></select>
<button type="button">Total</button><output aria-label="Summary">Idle</output>`
test('hashes labels, constraints, choices, button and result identities but excludes display and selected values', async () => {
  const digests = await session(calculator, async (page) => {
    const values = [(await readStage(page)).digest]
    await page.locator('select').selectOption('Large')
    await page.locator('output').evaluate((el) => {
      el.value = 'new result'
    })
    values.push((await readStage(page)).digest)
    for (const [selector, name, value] of [
      ['input', 'min', '2'],
      ['input', 'max', '6'],
      ['input', 'step', '1'],
      ['input', 'aria-label', 'Items'],
      ['option', 'label', 'Mini'],
      ['option', 'value', 'S'],
      ['button', 'textContent', 'Next'],
      ['output', 'aria-label', 'Quantity'],
    ]) {
      await page
        .locator(selector)
        .first()
        .evaluate(
          (el, [name, value]) => {
            if (name === 'textContent') el.textContent = value
            else el.setAttribute(name, value)
          },
          [name, value],
        )
      values.push((await readStage(page)).digest)
    }
    return values
  })
  assert.equal(digests[0], digests[1])
  assert.equal(new Set(digests).size, digests.length - 1)
})

test('impossible assignments and invalid native numbers never activate the button', async () => {
  const answers = await session(
    calculator + `<script>document.querySelector("button").onclick=()=>{ throw Error() }</script>`,
    async (page) => {
      const stage = await readStage(page)
      const results = []
      for (const bad of [
        ['x', 'Small'],
        ['1e999', 'Small'],
        ['3', 'Other'],
        ['3', ''],
        ['3', ' Large'],
        ['3', 'x'.repeat(257)],
        ['2', 'Small'],
      ])
        results.push(await playStage(page, stage, bad, 0))
      return results
    },
  )
  assert.deepEqual(answers, Array(7).fill(null))
})
test('text length and a previous field changed during the second fill are rechecked before click', async () => {
  const html = `<label>Mark<input minlength="2" maxlength="4"></label>
    <input aria-label="Name"><button type="button">Run</button>
    <script>
      const [a,b]=document.querySelectorAll('input')
      b.onchange=()=>{ a.value="changed" }
      document.querySelector('button').onclick=()=>{ throw Error() }
    </script>`
  const answers = await session(html, async (page) => {
    const stage = await readStage(page)
    const results = []
    for (const value of ['x', 'toolong', 'okay'])
      results.push(await playStage(page, stage, [value, 'Tea'], 0))
    return results
  })
  assert.deepEqual(answers, [null, null, null])
})

test('invalid routes and stale stages are rejected before interaction; a changed label during fill stops replay', async () => {
  const replay = (adjust, button) =>
    session(calculator, async (page) => {
      const stage = await readStage(page)
      await adjust(page, stage)
      return playStage(page, stage, ['3', 'Large'], button)
    })
  await assert.rejects(
    replay(() => {}, 1),
    failure('WIZARD_STAGE'),
  )
  await assert.rejects(
    replay((_, s) => {
      s.digest = '0'.repeat(64)
    }, 0),
    failure('WIZARD_CHANGED'),
  )
  await assert.rejects(
    replay(
      (page) =>
        page.locator('input').evaluate((el) => {
          el.oninput = () => {
            document.querySelector('button').innerText = 'Recalculate'
          }
        }),
      0,
    ),
    failure('WIZARD_CHANGED'),
  )
  await assert.rejects(
    replay(() => {}, 0),
    failure('WIZARD_CHANGED'),
  )
})

test('no implicit submission, hidden sensitive controls, invisible fields or unsupported controls', async () => {
  const codes = await session(calculator, async (page) => {
    const codes = []
    for (const html of [
      '<form></form>',
      '<input type="hidden">',
      '<input hidden style="display:block" aria-label="Area">',
      '<input hidden type="password">',
      '<input type="file" hidden>',
      '<section hidden><label>验证码<input></label></section>',
      '<input aria-label="Email">',
      '<a href="#other">Next</a>',
      '<button>Submit</button>',
      '<input aria-label="Area" disabled>',
      '<input aria-label="Area" style="opacity:0">',
      '<input>',
      '<input aria-label="Area" pattern=".+">',
      '<textarea></textarea>',
      '<select aria-label="Size"><option>A</option><option>A</option></select>',
      '<output><button type="button">Go</button></output>',
      '<input aria-label="A"><input aria-label="B">',
    ]) {
      await page.evaluate((html) => {
        const section = document.createElement('section')
        section.innerHTML = html
        document.body.append(section)
      }, html)
      try {
        await readStage(page)
        codes.push('accepted')
      } catch (error) {
        codes.push(error.message)
      }
      await page.evaluate(() => document.body.lastElementChild.remove())
    }
    return codes
  })
  assert.deepEqual(new Set(codes), new Set(['WIZARD_LAYOUT']))
  for (const html of [
    '<input aria-label="A"><output>3</output>',
    '<input aria-label="A" value="x"><button type="button">Run</button>',
    '<p>Idle</p>',
  ])
    await assert.rejects(session(html), failure('WIZARD_STAGE'))
})

test('offline guard still rejects side effects attempted by a button before showing a valid result', async () => {
  const html = `<button type="button">Start</button>
  <script>document.querySelector('button').onclick=()=>{
    try {window.alert("synthetic")} catch {}
    const out = document.createElement('output')
    out.textContent='Done'
    document.body.replaceChildren(out)
  }</script>`
  await assert.rejects(
    session(html, async (page) => playStage(page, await readStage(page), [], 0)),
    failure('WIDGET_DENIED'),
  )
})
