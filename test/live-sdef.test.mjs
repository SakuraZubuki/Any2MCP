import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { link, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { inspectBundle, inspectSdef } from '../dist/live/sdef.js'

const mac = process.platform === 'darwin'
const hash = (x) => createHash('sha256').update(x).digest('hex')
const definition = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE dictionary SYSTEM "file://localhost/System/Library/DTDs/sdef.dtd">
<dictionary xmlns:xi="http://www.w3.org/2001/XInclude">
  <xi:include href="file:///System/Library/ScriptingDefinitions/CocoaStandard.sdef" xpointer="xpointer(/dictionary/suite)"/>
  <suite name="Proofing" code="Prf " description="Document utilities">
    <command name="proofread" code="Prf read" description="Check spelling &amp; layout.">
      <direct-parameter description="Pages"><type type="page" list="yes"/></direct-parameter>
      <parameter name="language" code="lang" optional="yes" type="text"/>
      <parameter hidden="yes" name="hidden option"/>
      <result><type type="text"/><type type="boolean"/></result>
    </command>
    <command hidden="yes" name="hidden action" code="Prf hide"/>
    <class name="page" code="page">
      <property name="count" code="cnt " type="integer" access="r"/>
      <property name="summary" code="smry" type="text"/>
      <property name="hidden detail" code="priv" type="text" hidden="yes"/>
    </class>
    <class-extension extends="document"><property name="content" code="body" type="text" access="rw"/></class-extension>
  </suite>
  <suite name="Hidden" code="priv" hidden="yes"><command name="hidden action" code="nonepriv"/></suite>
</dictionary>`
const plist = (name = 'Proofreader.sdef') => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleIdentifier</key><string>org.sample.Proofreader</string>
  <key>CFBundleVersion</key><string>100</string>
  <key>CFBundleExecutable</key><string>Proofreader</string>
  <key>CFBundleShortVersionString</key><string>2.1</string>
  <key>Nested</key><dict><key>OSAScriptingDefinition</key><string>ignored.sdef</string></dict>
  ${name === null ? '' : '<key>OSAScriptingDefinition</key><string>' + name + '</string>'}
</dict></plist>`
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'sdef-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const app = join(directory, 'Proofreader.app'),
    contents = join(app, 'Contents'),
    resources = join(contents, 'Resources')
  const info = join(contents, 'Info.plist'),
    source = join(resources, 'Proofreader.sdef')
  await mkdir(resources, { recursive: true })
  await writeFile(info, plist())
  await writeFile(source, definition)
  return { directory, app, info, source, resources }
}

test('public metadata only; preserve event-code spaces, argument shape, descriptions and both byte digests', async (t) => {
  const { app, info, source } = await fixture(t)
  const result = await inspectSdef(app)
  assert.deepEqual(result, {
    bundle: 'org.sample.Proofreader',
    version: '2.1',
    file: 'Proofreader.sdef',
    infoDigest: hash(plist()),
    sourceDigest: hash(definition),
    omittedIncludes: 1,
    suites: [{ name: 'Proofing', code: 'Prf ', description: 'Document utilities' }],
    commands: [
      {
        suite: 'Proofing',
        name: 'proofread',
        code: 'Prf read',
        description: 'Check spelling & layout.',
        parameters: [
          {
            name: 'direct parameter',
            code: '',
            type: 'list of page',
            description: 'Pages',
            direct: true,
            optional: false,
          },
          {
            name: 'language',
            code: 'lang',
            type: 'text',
            description: '',
            direct: false,
            optional: true,
          },
        ],
        result: 'text | boolean',
      },
    ],
    classes: [
      {
        suite: 'Proofing',
        name: 'page',
        code: 'page',
        description: '',
        properties: [
          { name: 'count', code: 'cnt ', type: 'integer', access: 'r', description: '' },
          { name: 'summary', code: 'smry', type: 'text', access: 'unspecified', description: '' },
        ],
      },
      {
        suite: 'Proofing',
        name: 'document',
        code: '',
        description: '',
        properties: [
          { name: 'content', code: 'body', type: 'text', access: 'rw', description: '' },
        ],
      },
    ],
  })
  await writeFile(source, definition + '\n')
  assert.notEqual((await inspectSdef(app)).sourceDigest, result.sourceDigest)
  await writeFile(
    info,
    plist().replace(/<key>CFBundleShortVersionString<\/key><string>2\.1<\/string>/, ''),
  )
  const next = await inspectSdef(app)
  assert.equal(next.version, '100')
  assert.notEqual(next.infoDigest, result.infoDigest)
})

test('a missing root declaration returns undefined, even with a nested key and no resources', async (t) => {
  const { app, info, resources } = await fixture(t)
  await rm(resources, { recursive: true })
  await writeFile(info, plist(null))
  assert.equal(await inspectSdef(app), undefined)
})

test('unsafe paths, duplicate metadata, external entities and non-standard includes are rejected', async (t) => {
  const { app, info, source } = await fixture(t)
  for (const name of [
    '../Proofreader.sdef',
    '/tmp/Proofreader.sdef',
    'x/y.sdef',
    'a\\b.sdef',
    'file://localhost/x.sdef',
    'Proofreader.sdef?x',
    'Proofreader',
    '',
  ]) {
    await writeFile(info, plist(name))
    await assert.rejects(inspectSdef(app), /^Error: SDEF_/)
  }
  for (const body of [
    plist().replace('</plist>', '<dict/></plist>'),
    plist().replace(
      '<string>2.1</string>',
      '<string>2.1</string><key>CFBundleVersion</key><string>9</string>',
    ),
    plist().replace(
      /<!DOCTYPE .*?>/,
      '<!DOCTYPE plist [<!ENTITY bad SYSTEM "file:///external.invalid">]>',
    ),
    plist().replace('<string>2.1</string>', '<string><dict/></string>'),
    Buffer.alloc(1024 * 1024 + 1),
  ]) {
    await writeFile(info, body)
    await assert.rejects(inspectSdef(app), /^Error: SDEF_/)
  }
  await writeFile(info, plist())
  for (const body of [
    definition.replace(
      /<!DOCTYPE .*?>/,
      '<!DOCTYPE dictionary SYSTEM "https://external.invalid/other.dtd">',
    ),
    definition.replace(/<!DOCTYPE .*?>/, '<!DOCTYPE dictionary [<!ENTITY private "test">]>'),
    definition.replace(
      'file:///System/Library/ScriptingDefinitions/CocoaStandard.sdef',
      '../other.sdef',
    ),
    definition.replace(
      'file:///System/Library/ScriptingDefinitions/CocoaStandard.sdef',
      'https://external.invalid/extra.sdef',
    ),
    definition.replace('Check spelling', '&external;'),
    definition.replace('<suite name="Proofing"', '<suite href="other.xml" name="Proofing"'),
    definition.replace('</dictionary>', '<?xml-stylesheet href="other.xml"?></dictionary>'),
    definition.replace('type="text"', 'type="text" name="ambiguous"'),
    definition.replace('Prf read', 'bad'),
    '<dictionary>' + '<wrapper>'.repeat(32) + '</wrapper>'.repeat(32) + '</dictionary>',
    Buffer.alloc(512 * 1024 + 1),
    Buffer.from([0xff, 0x00]),
  ]) {
    await writeFile(source, body)
    await assert.rejects(inspectSdef(app), /^Error: SDEF_/)
  }
})

test('never follows bundle, directory, metadata or dictionary links, even to matching bytes', async (t) => {
  const { app, directory, resources, info, source } = await fixture(t)
  const other = join(directory, 'Alias.app')
  await symlink(app, other)
  await assert.rejects(inspectSdef(other), /SDEF_PATH/)
  for (const file of [source, resources, info]) {
    const orig = file + '.old'
    await rename(file, orig)
    await symlink(orig, file)
    await assert.rejects(inspectSdef(app), /SDEF_PATH/)
    await rm(file)
    await rename(orig, file)
  }
  await link(source, source + '.copy')
  await assert.rejects(inspectSdef(app), /SDEF_PATH/)
})

test(
  'macOS binary plist conversion consumes only a bounded stdin snapshot',
  { skip: !mac },
  async (t) => {
    const { app, info } = await fixture(t)
    for (const name of ['Proofreader.sdef', null]) {
      const bytes = await new Promise((resolve, reject) => {
        const process = execFile(
          '/usr/bin/plutil',
          ['-convert', 'binary1', '-o', '-', '--', '-'],
          { encoding: 'buffer', timeout: 2500 },
          (e, out) => (e ? reject(e) : resolve(out)),
        )
        process.stdin.end(plist(name))
      })
      await writeFile(info, bytes)
      const result = await inspectSdef(app)
      if (name === null) assert.equal(result, undefined)
      else {
        assert.equal(result.infoDigest, hash(bytes))
        assert.equal(result.commands[0].name, 'proofread')
      }
    }
  },
)

test(
  'installed Apple dictionaries are descriptive and do not need a running app',
  { skip: !mac },
  async (t) => {
    let seen = 0
    for (const [path, id] of [
      ['/System/Applications/Music.app', 'com.apple.Music'],
      ['/System/Applications/Calendar.app', 'com.apple.iCal'],
      ['/System/Applications/Notes.app', 'com.apple.Notes'],
      ['/System/Applications/Reminders.app', 'com.apple.reminders'],
      ['/System/Applications/Utilities/Terminal.app', 'com.apple.Terminal'],
      ['/System/Library/CoreServices/Finder.app', 'com.apple.finder'],
    ]) {
      const result = await inspectSdef(path)
      if (!result) continue
      seen++
      assert.equal(result.bundle, id)
      assert.ok(result.commands.length > 0)
      assert.ok(result.classes.some((entry) => entry.properties.length > 0))
      assert.ok(result.suites.every((s) => s.code.length === 4))
      assert.ok(result.commands.every((c) => c.code.length === 8))
      t.diagnostic(
        id +
          ' ' +
          result.version +
          ' commands=' +
          result.commands.length +
          ' classes=' +
          result.classes.length,
      )
    }
    assert.ok(seen >= 2)
  },
)

function extend(contents) {
  return plist().replace('</dict></plist>', contents + '</dict></plist>')
}
test('bundle evidence uses only the plist even when there is no executable or declared dictionary file', async (t) => {
  const { app, info, resources } = await fixture(t)
  await rm(resources, { recursive: true })
  const bytes = extend(`<key>CFBundleDocumentTypes</key><array>
   <dict>
     <key>CFBundleTypeRole</key><string>Editor</string>
     <key>CFBundleTypeExtensions</key><array><string>txt</string><string>md</string></array>
     <key>LSItemContentTypes</key><array><string>public.text</string></array>
   </dict>
   <dict><key>CFBundleTypeRole</key><string>None</string></dict>
   <dict><key>CFBundleTypeExtensions</key><array><string>*</string></array></dict>
  </array>
  <key>NSServices</key><array>
    <dict><key>NSMessage</key><string>checkSpelling</string></dict>
    <dict><key>NSMessage</key><string>checkSpelling</string></dict>
    <dict><key>NSPortName</key><string>Other field</string></dict>
  </array>`)
  await writeFile(info, bytes)
  assert.deepEqual(await inspectBundle(app), {
    bundle: 'org.sample.Proofreader',
    version: '2.1',
    executable: 'Proofreader',
    infoDigest: hash(bytes),
    documents: [
      { role: 'Editor', extensions: ['txt', 'md'], types: ['public.text'] },
      { role: 'None', extensions: [], types: [] },
      { role: 'unspecified', extensions: ['*'], types: [] },
    ],
    services: ['checkSpelling', 'checkSpelling'],
    scripting: true,
  })
  await writeFile(info, plist(null))
  const empty = await inspectBundle(app)
  assert.equal(empty.scripting, false)
  assert.deepEqual(empty.documents, [])
  assert.deepEqual(empty.services, [])
})

test('invalid bundle metadata is rejected without consulting other resources', async (t) => {
  const { app, info } = await fixture(t)
  for (const bytes of [
    plist().replace('<string>Proofreader</string>', '<string>../elsewhere</string>'),
    extend('<key>CFBundleDocumentTypes</key><string>public.text</string>'),
    extend(
      '<key>CFBundleDocumentTypes</key><array><dict><key>CFBundleTypeRole</key><string>Editor</string><key>CFBundleTypeRole</key><string>Viewer</string></dict></array>',
    ),
    extend(
      '<key>CFBundleDocumentTypes</key><array><dict><key>LSItemContentTypes</key><array><dict/></array></dict></array>',
    ),
    extend('<key>NSServices</key><array><dict><key>NSMessage</key><array/></dict></array>'),
    extend('<key>NSServices</key><array>' + '<dict/>'.repeat(513) + '</array>'),
  ]) {
    await writeFile(info, bytes)
    await assert.rejects(inspectBundle(app), /SDEF_INFO/)
  }
  await rename(info, info + '.real')
  await symlink(info + '.real', info)
  await assert.rejects(inspectBundle(app), /SDEF_PATH/)
})

test(
  'opt-in macOS bundle regression on five named installations',
  {
    skip: !mac || process.env.ANY2MCP_BUNDLE_TEST !== '1',
  },
  async (t) => {
    for (const [path, bundle, executable] of [
      ['/Applications/WPS Office.app', 'com.kingsoft.wpsoffice.mac', 'wpsoffice'],
      ['/System/Applications/TextEdit.app', 'com.apple.TextEdit', 'TextEdit'],
      ['/System/Library/CoreServices/Finder.app', 'com.apple.finder', 'Finder'],
      ['/Applications/Visual Studio Code.app', 'com.microsoft.VSCode', 'Code'],
      [
        process.env.ANY2MCP_NATIVE_OFFICE_APP ?? '/Applications/LibreOffice.app',
        'org.libreoffice.script',
        'soffice',
      ],
    ]) {
      const data = await inspectBundle(path)
      assert.equal(data.bundle, bundle)
      assert.equal(data.executable, executable)
      assert.match(data.infoDigest, /^[0-9a-f]{64}$/)
      assert.ok(
        data.documents.some(
          (entry) => entry.role === 'Editor' && (entry.types.length || entry.extensions.length),
        ),
      )
      if (bundle === 'com.apple.finder') assert.equal(data.scripting, true)
      t.diagnostic(
        bundle +
          ' ' +
          data.version +
          ' documents=' +
          data.documents.length +
          ' services=' +
          data.services.length,
      )
    }
  },
)
