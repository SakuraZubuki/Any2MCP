import { execFile } from 'node:child_process'
import { formats, learned, strings, type Contract } from './capability.js'

// Use Pandoc's own capability discovery. Executable and switches never come from MCP arguments.
function run(args: string[], input = ''): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'pandoc',
      args,
      {
        timeout: 5000,
        maxBuffer: 128 * 1024,
        encoding: 'utf8',
        shell: false,
        env: { PATH: process.env.PATH, LANG: 'en_US.UTF-8' },
      },
      (err, out) => {
        if (err) reject(new Error('Pandoc failed. Check installation and supported formats.'))
        else resolve(out.trimEnd())
      },
    )
    child.stdin?.on('error', () => reject(new Error('Pandoc could not read input')))
    child.stdin?.end(input)
  })
}
async function getVersion() {
  const version = (await run(['--version'])).match(/^pandoc (\d+(?:\.\d+){1,4})\s/)?.[1]
  if (!version) throw new Error('Unrecognized Pandoc version')
  return version
}
type Conversion = Extract<Contract, { provider: 'pandoc' }>
function plain(from: Conversion['from'], text: string) {
  return run(['--sandbox', '--from=' + from, '--to=plain', '--wrap=none'], text)
}
export async function discoverPandoc() {
  const [version, readers, writers] = await Promise.all([
    getVersion(),
    run(['--list-input-formats']),
    run(['--list-output-formats']),
  ])
  if (!writers.split(/\s+/).includes('plain')) throw new Error('Missing plain text writer')
  const tools = []
  for (const from of formats) {
    if (!readers.split(/\s+/).includes(from)) continue
    const input = from === 'html' ? '<p><strong>Any2MCP</strong></p>' : '**Any2MCP**'
    if ((await plain(from, input)) !== 'Any2MCP') continue
    const field = { name: 'text', min: 1, max: 4096 } as const
    tools.push(
      learned({
        origin: 'cli:pandoc',
        path: '/' + from + '/plain',
        name: 'pandoc_' + from + '_to_plain',
        contract: {
          provider: 'pandoc',
          version,
          from,
          to: 'plain',
          inputs: [field],
          outputs: [field],
        },
      }),
    )
  }
  if (!tools.length) throw new Error('No supported conversion passed its sample')
  return tools
}
export async function convert(spec: Conversion, text: string) {
  if ((await getVersion()) !== spec.version) throw new Error('Pandoc version changed')
  return strings(spec.outputs).parse({ text: await plain(spec.from, text) })
}
