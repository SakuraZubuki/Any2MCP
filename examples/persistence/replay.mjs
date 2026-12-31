import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const labels = {
  hike: '新建森林徒步',
  photo: '添加摄影展',
  club: '添加读书会',
  reschedule: '找到旧笔记并改时间',
  inspect: '按主题找到活动',
  rename: '改名并保留正文',
  recipe: '编辑另一款应用',
  copy: '跨应用复制笔记',
  revise: '核对后修改菜谱',
  locate: '检索正文并读出原文',
  scroll: '滚动到旧笔记改时间',
  missing: '检索没有命中的词',
  ambiguous: '多条命中时保留原文',
  start: '新建集合通知',
  amend: '修改原笔记',
  transfer: '复制到另一款应用',
  read: '查阅上次的记录',
  todo: '新建两项待办',
  todo2: '完成其中一项',
  handoff: '转交未完成的事项',
  remove: '删除指定记录',
}
const json = async (file) => JSON.parse(await readFile(file, 'utf8'))

// Only use known task directories. Treat all page, model and tool strings
// as data, even though the examples operate on approved offline copies.
export async function replay(root) {
  const { checks } = await json(join(root, 'checks.json'))
  const tasks = []
  for (const { mode, stateVerified } of checks) {
    if (!Object.hasOwn(labels, mode) || stateVerified !== true) throw Error('Unverified recording')
    const folder = join(root, mode)
    const { goal, initial, steps, answer, dataIntents, readingTarget, documentSearch } = await json(
      join(folder, 'session.json'),
    )
    const reopened = await json(join(folder, 'reopened.json'))
    tasks.push({
      mode,
      label: mode === 'amend' && documentSearch ? '按正文找到并改时间' : labels[mode],
      goal,
      initial,
      steps,
      answer,
      dataIntents,
      readingTarget,
      documentSearch,
      reopened,
    })
  }
  if (!tasks.length) throw Error('No tasks')
  const template = await readFile(new URL('replay.html', import.meta.url), 'utf8')
  const html = template.replace('@@DATA@@', () => JSON.stringify(tasks).replaceAll('<', '\\u003c'))
  await writeFile(join(root, 'replay.html'), html, { mode: 0o600, flag: 'wx' })
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw Error('Specify a completed persistence demo directory')
  await replay(process.argv[2])
}
