import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import {
  hash,
  regular,
  linuxImage,
  linuxRegistration,
  launchIssue,
  type DesktopSource,
} from './local.js'
import { parseJson } from '../strict-json.js'

// A client must supply an immutable ID of a trusted local image. No host
// filesystem mounts, named volumes, network, shell interpolation or pulls.
export function containerCommand(image: string, command: string, args: string[]) {
  if (!linuxImage.safeParse(image).success) throw Error('DESKTOP_IMAGE')
  return {
    command: 'docker',
    args: [
      'run',
      '--rm',
      '-i',
      '--init',
      '--pull=never',
      '--network=none',
      '--user=1000:1000',
      '--read-only',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--pids-limit=192',
      '--memory=1g',
      '--tmpfs=/tmp:rw,nosuid,nodev,mode=1777,size=128m',
      '--tmpfs=/run/any2mcp:rw,nosuid,nodev,mode=0700,uid=1000,gid=1000,size=128m',
      '--workdir=/tmp',
      '--entrypoint=/usr/bin/env',
      image,
      '-i',
      command,
      ...args,
    ],
  }
}

export async function inspectLinux(
  file: string,
  image?: string,
  blank?: DesktopSource['blankDocument'],
) {
  if (
    (image === undefined && process.platform !== 'linux') ||
    !/^\/usr\/bin\/[A-Za-z0-9][A-Za-z0-9+._-]{0,119}$/.test(file)
  )
    throw Error('DESKTOP_EXECUTABLE')
  const inspector = await regular(
    fileURLToPath(new URL('../../runtime/linux/Inspect.py', import.meta.url)),
    16384,
  )
  const command = '/usr/bin/python3',
    args = ['-I', '-B', '-c', inspector.toString('utf8'), file]
  if (image && blank === 'file') args.push('--draft-file')
  const job = image === undefined ? { command, args } : containerCommand(image, command, args)
  const { stdout } = await promisify(execFile)(job.command, job.args, {
    encoding: 'buffer',
    timeout: 20000,
    maxBuffer: 16384,
    env: image === undefined ? { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' } : process.env,
  }).catch(() => {
    throw Error('DESKTOP_INSPECT')
  })
  const raw = parseJson(stdout)
  const parsed = linuxRegistration.safeParse(raw)
  if (!parsed.success) {
    if (
      raw &&
      typeof raw === 'object' &&
      'error' in raw &&
      ['EXECUTABLE', 'LIMIT', 'REGISTRATION'].includes(String(raw.error))
    )
      throw Error('DESKTOP_' + String(raw.error))
    throw Error('DESKTOP_INSPECT')
  }
  const linux = parsed.data
  return {
    linux,
    ...(image === undefined ? {} : { image }),
    digest: hash(JSON.stringify([file, linux, image ?? null])),
  }
}

export async function analyzeLinux(file: string, image?: string) {
  const { linux, digest } = await inspectLinux(file, image)
  return {
    ...linux,
    file,
    image,
    sourceDigest: digest,
    platform: 'linux',
    provider: null,
    candidates: [],
    verified: [],
    next: 'live-desktop',
  }
}

export function linuxDriver(
  driver: string,
  file: string,
  root: string,
  image?: string,
  menus?: string[],
  selectionText?: boolean,
  blankDocument?: DesktopSource['blankDocument'],
  openDialog?: DesktopSource['openDialog'],
  launch?: NonNullable<DesktopSource['linux']>['launch'],
) {
  const issue = launchIssue({ selectionText, blankDocument, openDialog }, image, menus)
  if (issue) throw Error(issue)
  if (
    launch !== undefined &&
    (blankDocument !== 'file' || !linuxRegistration.shape.launch.safeParse(launch).success)
  )
    throw Error('DESKTOP_BLANK_SCOPE')
  const mode = launch === '-b' ? 'block-file' : launch ? 'python-file' : blankDocument
  const home = image ? '/run/any2mcp' : root
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: home,
    LANG: 'C.UTF-8',
    TMPDIR: home,
    XDG_RUNTIME_DIR: home,
    GDK_BACKEND: 'x11',
    GTK_A11Y: 'atspi',
    GSETTINGS_BACKEND: 'memory',
    NO_AT_BRIDGE: '0',
    QT_ACCESSIBILITY: '1',
    DBUS_SYSTEM_BUS_ADDRESS: 'unix:path=' + home + '/no-system-bus',
  }
  const command = '/usr/bin/xvfb-run',
    args = [
      '-a',
      '-s',
      '-screen 0 1280x800x24 -nolisten tcp',
      '/usr/bin/dbus-run-session',
      '--',
      '/usr/bin/python3',
      '-I',
      '-B',
      '-c',
      driver,
      file,
      home,
      ...(selectionText ? ['--selection-text'] : []),
      ...(mode ? ['--blank-document=' + mode] : []),
      ...(openDialog ? ['--open-dialog=' + JSON.stringify(openDialog)] : []),
      ...(menus === undefined ? [] : [JSON.stringify(menus)]),
    ]
  if (!image) return { command, args, env }
  const settings = Object.entries(env).map(([k, v]) => k + '=' + v)
  return {
    ...containerCommand(image, '/usr/bin/env', [...settings, command, ...args]),
    env: process.env,
  }
}
