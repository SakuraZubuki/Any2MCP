'use strict'

const prices = new Map([
  ['书纸', 2],
  ['铜版纸', 3],
  ['白卡纸', 4],
])
const storageKey = 'paper-studio.jobs'
const byId = (id) => document.getElementById(id)
const fee = (job) => '¥' + prices.get(job.stock) * job.copies
const same = (a, b) =>
  a && b && a.project === b.project && a.stock === b.stock && a.copies === b.copies
const valid = (job) =>
  job &&
  typeof job.project === 'string' &&
  job.project.trim() &&
  job.project.length <= 48 &&
  prices.has(job.stock) &&
  Number.isInteger(job.copies) &&
  job.copies >= 1 &&
  job.copies <= 500

function readDesk() {
  const saved = JSON.parse(sessionStorage.getItem(storageKey) || 'null')
  return {
    draft: valid(saved?.draft) ? saved.draft : null,
    records: Array.isArray(saved?.records) ? saved.records.filter(valid) : [],
  }
}

function writeDesk(data) {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(data))
    return true
  } catch {
    statusText('当前标签页无法保存，请检查浏览器存储设置。')
    return false
  }
}

function element(tag, text) {
  const el = document.createElement(tag)
  el.textContent = text
  return el
}

function statusText(text, success = false) {
  byId('status').textContent = text
  byId('status').classList.toggle('success', success)
}

function displayDesk({ records }) {
  const pending = byId('pending')
  let remaining = 0
  for (const row of pending.tBodies[0].rows) {
    const job = {
      project: row.cells[0].textContent.trim(),
      stock: row.cells[1].textContent.trim(),
      copies: Number(row.querySelector('data').value),
    }
    row.hidden = records.some((record) => same(record, job))
    if (!row.hidden) remaining++
  }
  pending.hidden = remaining === 0
  byId('no-pending').hidden = remaining !== 0
  byId('pending-count').textContent = remaining + ' 项'

  const history = byId('records')
  const body = history.tBodies[0]
  body.replaceChildren()
  for (const job of records) {
    const row = body.insertRow()
    const name = element('th', job.project)
    name.scope = 'row'
    row.append(
      name,
      element('td', job.stock),
      element('td', job.copies + ' 份'),
      element('td', fee(job)),
    )
  }
  byId('records-count').textContent = records.length + ' 项'
  history.hidden = records.length === 0
  byId('no-records').hidden = records.length !== 0
}

function editDesk(desk, signal) {
  const project = byId('project'),
    stock = byId('stock'),
    copies = byId('copies')
  const save = byId('save'),
    link = document.querySelector('.next')
  project.value = desk.draft?.project ?? ''
  stock.value = desk.draft?.stock ?? ''
  copies.value = desk.draft?.copies ?? ''
  const current = () => ({
    project: project.value.trim(),
    stock: stock.value,
    copies: copies.valueAsNumber,
  })
  function refresh() {
    const job = current()
    const ready = same(job, desk.draft)
    save.disabled = !valid(job)
    save.hidden = !!ready
    link.hidden = !ready
    if (ready) statusText('已暂存，可进入复核。', true)
    else if (copies.value && !copies.validity.valid) statusText('份数需为 1 到 500 的整数。')
    else if (valid(job)) statusText('填写完成，请暂存。')
    else statusText('请填写项目名、材料和份数。')
  }
  for (const field of [project, stock, copies]) {
    field.addEventListener('input', refresh, { signal })
    field.addEventListener('change', refresh, { signal })
  }
  save.addEventListener(
    'click',
    () => {
      const draft = current()
      if (!valid(draft) || !writeDesk({ ...desk, draft })) return
      desk.draft = draft
      refresh()
    },
    { signal },
  )
  refresh()
}

function reviewDesk(desk, signal) {
  const job = desk.draft ?? desk.records[0]
  const confirm = byId('confirm')
  byId('summary').hidden = !job
  if (job) {
    byId('project').textContent = job.project
    byId('stock').textContent = job.stock
    byId('copies').textContent = job.copies + ' 份'
    byId('rate').textContent = '¥' + prices.get(job.stock) + ' / 份'
    byId('amount').value = fee(job)
  }
  confirm.hidden = !desk.draft
  confirm.disabled = !desk.draft
  document.querySelector('.next').hidden = !!desk.draft
  byId('state').textContent = desk.draft ? '待确认' : job ? '已确认' : '无记录'
  byId('state').classList.toggle('success', !desk.draft && !!job)
  if (desk.draft) statusText('请核对上方信息。')
  else if (job) statusText('已确认打样，工作台已更新。', true)
  else statusText('当前没有暂存的打样。')
  if (desk.draft)
    confirm.addEventListener(
      'click',
      () => {
        const updated = { draft: null, records: [desk.draft, ...desk.records] }
        if (writeDesk(updated)) showPage()
      },
      { signal },
    )
}

for (const [stock, rate] of prices) {
  const line = document.createElement('div')
  line.append(element('dt', stock), element('dd', '¥' + rate + ' / 份'))
  document.querySelector('.rates').append(line)
}

// 浏览器恢复上一页时，按当前标签页的最新记录重新展示，避免重复提交。
let bindings
function showPage() {
  bindings?.abort()
  bindings = new AbortController()
  const desk = readDesk()
  if (document.body.dataset.page === 'desk') displayDesk(desk)
  if (document.body.dataset.page === 'edit') editDesk(desk, bindings.signal)
  if (document.body.dataset.page === 'review') reviewDesk(desk, bindings.signal)
}
showPage()
window.addEventListener('pageshow', (event) => {
  if (event.persisted) showPage()
})
