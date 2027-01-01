import { resolve } from 'node:path'
import { desktopApproval, desktopInputSchema, inspect } from '../../dist/live/desktop.js'
import { hash } from '../../dist/live/local.js'
import { describe, manifest } from '../../dist/live/manifest.js'
import { VERSION } from '../../dist/version.js'

// A second pinned application with one blank, independently exercised document.
export function documentService() {
  const control = {
    kind: 'multiline',
    label: 'Document',
    path: [1],
    identifier: '',
    role: 'TEXT',
    disabled: false,
    value: '',
  }
  const name = 'desktop_set_document'
  const source = {
    type: 'desktop',
    file: resolve('Editor.app'),
    digest: hash('editor'),
    controls: [],
    selected: [name],
    trials: true,
  }
  const identity = {
    bundle: 'mock.editor',
    bridgeDigest: hash('bridge'),
    initial: hash('blank'),
    candidates: inspect({ title: 'Draft', controls: [control], lines: [] }),
  }
  const approval = desktopApproval(source, identity)
  const trials = [
    {
      name,
      sample: 'A2m Sample',
      before: identity.initial,
      after: hash('written'),
      changed: true,
      revealed: [],
    },
  ]
  return manifest.parse({
    version: 1,
    engine: VERSION,
    visible: false,
    edit: true,
    source: { ...source, approval },
    identity: { ...identity, approval, trials },
    actions: describe({
      tools: [
        { name: 'desktop_read', description: 'Read', mutates: false, inputSchema: {} },
        { name, description: 'Write', mutates: true, inputSchema: desktopInputSchema(control) },
      ],
    }),
  })
}
