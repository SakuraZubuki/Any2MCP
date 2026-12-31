import { learned, type Capability } from '../capability.js'
import { learnDatasetExamples } from '../dataset/index.js'
import { learnEditor } from '../editor/index.js'
import { learnBoundFilter } from '../filter/index.js'
import { preparePython } from '../python/index.js'
import { learnVim } from '../vim/index.js'
import { prepareSpecExamples } from '../spec/index.js'
import type { resolveGrants } from '../grants.js'
import type { Grants } from './sources.js'
import type { Project } from './project.js'

type Source = Project['sources'][number]
type Inline = Extract<
  Source,
  { kind: 'dataset' | 'editor' | 'filter' | 'vim' | 'spec-examples' | 'python' }
>
export function isInline(s: Source): s is Inline {
  return ['dataset', 'editor', 'filter', 'vim', 'spec-examples', 'python'].includes(s.kind)
}

function approved<T>(map: Map<string, T>, id: string | undefined, code: string): T {
  const item = id === undefined ? (map.size === 1 ? [...map.values()][0] : undefined) : map.get(id)
  if (!item) throw new Error(code)
  return item
}

// The project may select a pre-approved revision. It never supplies a
// filename, executable, flag vector or code to the local learners.
export async function prepareInline(
  s: Inline,
  policy: Grants,
  grants: Awaited<ReturnType<typeof resolveGrants>>,
): Promise<() => Promise<Capability>> {
  const { name, examples } = s
  switch (s.kind) {
    case 'dataset': {
      const source = approved(grants.datasets, s.snapshot, 'GENERATE_DATASET_REQUIRED')
      const { contract } = await learnDatasetExamples(source.file, name, examples)
      if (contract.sourceDigest !== source.sourceDigest || contract.format !== source.format)
        throw new Error('GENERATE_SOURCE_CHANGED')
      const tool = learned({ name, origin: 'file:dataset', path: '/' + name, contract })
      return async () => tool
    }
    case 'spec-examples': {
      if (!policy.allowOrigin.includes(s.origin)) throw new Error('GENERATE_ORIGIN_REQUIRED')
      if (!policy.confirmRead) throw new Error('GENERATE_CONFIRM_READ')
      if (!s.candidates.every((c) => policy.allowOperation?.includes(c)))
        throw new Error('GENERATE_OPERATION_REQUIRED')
      const prepare = prepareSpecExamples(s.document, s.origin, name, examples, s.candidates)
      return async () => learned(await prepare())
    }
    case 'python': {
      if (
        !policy.allowFunction?.includes(name) ||
        !s.candidates.every((c) => policy.allowPythonCandidate?.includes(name + '.' + c))
      )
        throw new Error('GENERATE_PYTHON_REQUIRED')
      const source = approved(grants.python, s.snapshot, 'GENERATE_PYTHON_REQUIRED')
      const plan = preparePython(source, name, examples, s.candidates)
      return async () => learned(await plan())
    }
    case 'filter': {
      const binding = approved(grants.filters, s.profile, 'GENERATE_FILTER_REQUIRED')
      return async () => learned(await learnBoundFilter(binding, name, examples))
    }
    case 'editor':
      if (!policy.allowEditor) throw new Error('GENERATE_EDITOR_REQUIRED')
      return async () =>
        learned({
          origin: 'editor:vscode',
          path: '/' + name,
          ...(await learnEditor(name, examples, { maxSteps: s.maxSteps })),
        })
    case 'vim':
      if (!policy.allowVim) throw new Error('GENERATE_VIM_REQUIRED')
      return async () =>
        learned({
          origin: 'editor:vim',
          path: '/' + name,
          ...(await learnVim(name, examples, s.maxSteps)),
        })
  }
}
