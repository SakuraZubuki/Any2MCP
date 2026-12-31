import { lstat, mkdtemp, realpath, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { isDeepStrictEqual as same } from 'node:util'
import { z } from 'zod'
import { identifier, learned, saveTool } from '../capability.js'
import { publish } from '../publish.js'
import { catalogPin } from '../team/contract.js'
import { loadPythonSources, preparePython } from './index.js'
import { approvedMethods, digest, hash, list } from './contract.js'

// A plan carries no path or executable. Module paths come from the local owner.
const request = z
  .strictObject({
    version: z.literal(1),
    tools: z
      .array(
        z.strictObject({
          name: identifier,
          snapshot: digest,
          candidates: approvedMethods,
          bind: z.array(z.string().max(127)).max(3).optional(),
          examples: z.json(),
        }),
      )
      .min(1)
      .max(32),
  })
  .refine((v) => list(v.tools.map((t) => t.name.toLowerCase())))

export async function planKit(raw: unknown, files: string[]) {
  const parsed = request.safeParse(raw)
  if (!parsed.success) throw new Error('PYTHON_KIT_FORMAT')
  const modules = await loadPythonSources(files)
  const names = new Set(parsed.data.tools.map((t) => t.snapshot))
  if (modules.size !== names.size || [...names].some((n) => !modules.has(n)))
    throw new Error('PYTHON_KIT_SCOPE')
  const jobs = parsed.data.tools.map((t) => {
    const source = modules.get(t.snapshot)!
    const execute = preparePython(source, t.name, t.examples, t.candidates, t.bind)
    const { programDigest, sourceDigest, bridgeDigest, version } = source
    const { candidates, training, examplesDigest } = execute
    const review = {
      name: t.name,
      sourceDigest,
      programDigest,
      bridgeDigest,
      version,
      methods: t.candidates,
      bind: t.bind ?? [],
      candidates,
      training,
      heldOut: 1,
      examplesDigest,
    }
    return { review, execute }
  })
  const tools = jobs.map((j) => j.review)
  const upperBound = tools.reduce((n, t) => n + t.training * t.candidates + 2, 0)
  if (upperBound > 1024) throw new Error('PYTHON_KIT_BUDGET')
  const planDigest = hash(['python-kit-v1', tools])
  const report = { planDigest, tools, upperBound, authorization: 'none' }
  async function install(directory: string, expected: string) {
    if (expected !== planDigest) throw new Error('PYTHON_KIT_CHANGED')
    const target = resolve(directory)
    if (
      await lstat(target).catch((e) => {
        if (e.code !== 'ENOENT') throw e
        return null
      })
    )
      throw new Error('PYTHON_KIT_EXISTS')
    const parent = await realpath(dirname(target))
    const stage = await mkdtemp(join(parent, '.python-kit-'))
    try {
      const learnedTools = []
      for (const job of jobs) {
        const tool = learned(await job.execute())
        await saveTool(stage, tool)
        learnedTools.push(tool)
      }
      if (!same(modules, await loadPythonSources(files))) throw new Error('PYTHON_CHANGED')
      await publish(stage, join(parent, basename(target)))
      return {
        planDigest,
        pin: catalogPin(learnedTools),
        authorization: 'none',
        tools: learnedTools.map((tool) => {
          const c = tool.contract
          if (c.provider !== 'python') throw new Error('PYTHON_KIT_TYPE')
          return {
            name: tool.name,
            method: c.method,
            sourceDigest: c.sourceDigest,
            parameters: c.parameters,
            fields: c.fields,
            training: c.training,
            heldOut: c.heldOut,
            probes: c.probes,
            fingerprint: tool.evidence.fingerprint,
          }
        }),
      }
    } finally {
      await rm(stage, { recursive: true, force: true })
    }
  }
  return { report, install }
}
