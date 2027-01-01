import type { Catalog } from './contract.js'

export const blankAdapter = `// root 是本地应用数据目录。action 是目录中的动作 ID，args 已转换为应用字段名。
// read 只读，未找到返回 null，找到时返回真实记录 {id, fields}，不得回显请求代替读取。
export async function read({ root, action, args, requestId }) {
  throw Error('ADAPTER_READ_NOT_IMPLEMENTED')
}

// write 只写一次，按成员身份或 requestId 防重复。由调用方再次 read 核对结果。
export async function write({ root, action, args, requestId }) {
  throw Error('ADAPTER_WRITE_NOT_IMPLEMENTED')
}
`

// This small application stores one local record per business key. No field
// from a request is ever used as a path component.
const adapter = `import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

function address({ root, action, args, requestId }) {
  let key
  switch (action) {
    case 'like_track': key = [action, args.song_id]; break
    case 'add_to_playlist': key = [action, args.playlist_id, args.song_id]; break
    case 'start_meeting':
    case 'schedule_meeting': key = ['meeting', requestId]; break
    default: throw Error('DEMO_ACTION')
  }
  const id = createHash('sha256').update(JSON.stringify(key)).digest('hex')
  return { id, file: join(root, 'demo-' + id + '.json') }
}

export async function read(input) {
  const { id, file } = address(input)
  let handle
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096) throw Error('DEMO_FILE')
    const record = JSON.parse(await handle.readFile('utf8'))
    if (record.id !== id) throw Error('DEMO_RECORD')
    return record
  } finally {
    await handle.close()
  }
}

export async function write(input) {
  const { id, file } = address(input)
  await writeFile(file, JSON.stringify({ id, fields: input.args }), { flag: 'wx', mode: 0o600 })
}
`

type Action = Catalog['actions'][number]
function action(
  id: string,
  description: string,
  fields: Action['fields'],
  rows: string[][],
): Action {
  const demos = rows.map((row) => {
    const args = Object.fromEntries(Object.keys(fields).map((key, i) => [key, row[i]!]))
    return { args, observed: { ...args } }
  })
  return { id, description, fields, demos }
}

export function demoKit() {
  const catalog: Catalog = {
    app: 'Demo',
    revision: '1',
    actions: [
      action('like_track', '在本地收藏一首歌曲。', { song_id: 'id' }, [
        ['track1'],
        ['track2'],
        ['track3'],
      ]),
      action('add_to_playlist', '将歌曲加入本地歌单。', { song_id: 'id', playlist_id: 'id' }, [
        ['track1', 'morning'],
        ['track2', 'work'],
        ['track3', 'evening'],
      ]),
      action('start_meeting', '按主题创建本地快速会议记录。', { subject: 'text' }, [
        ['设计评审'],
        ['制作同步'],
        ['项目复盘'],
      ]),
      action(
        'schedule_meeting',
        '按 UTC 时间和分钟时长预约本地会议。',
        { subject: 'text', start_time: 'utc', duration: 'minutes' },
        [
          ['排练', '2030-03-12T09:00:00Z', '30'],
          ['验收', '2030-04-23T10:30:00Z', '45'],
          ['交流', '2030-05-16T08:00:00Z', '60'],
        ],
      ),
    ],
  }
  const aliases: Record<string, string> = {
    song_id: 'trackId',
    playlist_id: 'playlistId',
    subject: 'topic',
    start_time: 'startAt',
    duration: 'minutes',
  }
  const tools = catalog.actions.map(({ id, demos }) => ({
    name: id,
    action: id,
    inputs: demos.map(({ args }) =>
      Object.fromEntries(Object.entries(args).map(([key, value]) => [aliases[key]!, value])),
    ),
  }))
  return { catalog, lesson: { tools }, adapter }
}
