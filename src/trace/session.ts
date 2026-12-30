import { isDeepStrictEqual as same } from 'node:util'
import { join } from 'node:path'
import { lstat, mkdtemp, rm, link, unlink, writeFile } from 'node:fs/promises'
import { call, transportOptions, withClient } from '../client.js'
import { strings } from '../capability.js'
import { parseProject } from '../generate/project.js'
import type { Grants } from '../generate/sources.js'
import { deploy } from '../generate/deploy.js'
import { publish } from '../publish.js'
import { openCatalog, openStudio } from '../studio/workspace.js'
import { planWorkflow } from '../workflows/index.js'
import { stepRow, inferTrace, type Trace, type Row } from './infer.js'

const keys = (r: Row) => Object.keys(r).sort().join(',')
const values = (steps: Trace['steps']) => steps.flatMap((s) => Object.values(s.output))

export async function teacherConfig(directory: string, workspace: string, policy: Grants) {
  const { source, root, tools, scope } = await openCatalog(directory, workspace, policy)
  return {
    mcpServers: {
      any2mcp_teacher: transportOptions(source, scope(tools), {
        teacher: root,
        keepExamples: policy.keepExamples,
      }),
    },
  }
}

export async function recording(directory: string, workspace: string, policy: Grants) {
  const app = await openStudio(directory, workspace, policy)
  const { source, tools, scope, root } = app
  const traces: Trace[] = []
  let draft: Omit<Trace, 'output'> | undefined
  let previewed = false
  let calls = 0,
    attempts = 0
  function begin(input: Row) {
    if (draft) throw new Error('TRACE_ACTIVE')
    if (traces.length >= 11) throw new Error('TRACE_LIMIT')
    if (traces[0] && keys(traces[0].input) !== keys(input)) throw new Error('TRACE_FIELDS')
    if (traces.some((t) => same(t.input, input))) throw new Error('TRACE_DUPLICATE_INPUT')
    draft = { input, steps: [] }
    previewed = false
    return { example: traces.length + 1 }
  }

  async function step(name: string, input: Row) {
    if (!draft) throw new Error('TRACE_INACTIVE')
    const expected = traces[0]?.steps[draft.steps.length]
    if (traces.length && name !== expected?.tool) throw new Error('TRACE_SEQUENCE')
    if (draft.steps.length >= 8 || calls >= 256) throw new Error('TRACE_LIMIT')
    const target = tools.find((t) => t.name === name)
    if (!target || !('outputs' in target.contract)) throw new Error('TRACE_SCOPE')
    const { inputs, outputs } = target.contract
    if (!strings(inputs).safeParse(input).success) throw new Error('TRACE_ARGUMENTS')
    const available = new Set([...Object.values(draft.input), ...values(draft.steps)])
    for (const f of inputs) {
      const value = input[f.name]!
      if (
        !available.has(value) &&
        !(
          'choices' in f &&
          Array.isArray(f.choices) &&
          f.choices.includes(value) &&
          /^[a-zA-Z0-9_-]{1,64}$/.test(value)
        )
      )
        throw new Error('TRACE_UNOBSERVED_ARGUMENT')
    }
    calls++
    // The caller supplies only arguments. Results come from a newly pinned SDK client.
    const raw = await withClient(source, scope([target]), (c) => call(c, name, input)).catch(() => {
      throw new Error('TRACE_CALL_FAILED')
    })
    const result = stepRow.safeParse(raw)
    if (!result.success || !strings(outputs).safeParse(result.data).success)
      throw new Error('TRACE_RESULT')
    await app.recheck()
    draft.steps.push({ tool: name, input, output: result.data })
    return { step: draft.steps.length, output: result.data }
  }
  function finish(output: Row) {
    if (!draft) throw new Error('TRACE_INACTIVE')
    if (!draft.steps.length || (traces[0] && draft.steps.length !== traces[0].steps.length))
      throw new Error('TRACE_SEQUENCE')
    if (traces[0] && keys(output) !== keys(traces[0].output)) throw new Error('TRACE_FIELDS')
    const observed = new Set(values(draft.steps))
    if (Object.values(output).some((v) => !observed.has(v)))
      throw new Error('TRACE_UNOBSERVED_RESULT')
    traces.push({ ...draft, output })
    draft = undefined
    return { recorded: traces.length }
  }
  function discard(all = false) {
    draft = undefined
    previewed = false
    if (all) traces.length = 0
    return { recorded: traces.length }
  }
  function infer() {
    if (draft) throw new Error('TRACE_ACTIVE')
    if (traces.length < 2) throw new Error('TRACE_NEED_EXAMPLES')
    return inferTrace(traces, tools)
  }
  function preview() {
    const result = infer()
    previewed = true
    return result
  }

  async function create(name: string, holdout: Pick<Trace, 'input' | 'output'>) {
    if (!previewed) throw new Error('TRACE_PREVIEW_REQUIRED')
    if (tools.some((t) => t.name.toLowerCase() === name.toLowerCase()))
      throw new Error('GENERATE_DUPLICATE_NAME')
    const { workflow, evidence } = infer()
    const project = parseProject({
      version: 1,
      name,
      sources: 'granted',
      examples: [...traces.map(({ input, output }) => ({ input, output })), holdout],
    })
    const exampleFile = policy.keepExamples ? name + '.examples.json' : undefined
    const receipt =
      JSON.stringify(
        { version: 1, name, sources: 'granted', examples: project.examples },
        null,
        2,
      ) + '\n'
    if (exampleFile && Buffer.byteLength(receipt) > 2 * 1024 * 1024)
      throw new Error('TRACE_EXAMPLES_SIZE')
    const dest = join(root, name)
    if (
      await lstat(dest).catch((e) => {
        if (e.code !== 'ENOENT') throw e
        return undefined
      })
    )
      throw new Error('GENERATE_DESTINATION_EXISTS')
    if (attempts >= 16) throw new Error('TRACE_PUBLISH_LIMIT')
    attempts++
    const selected = tools.filter((t) => workflow.steps.some((s) => s.tool === t.name))
    const grant = scope(selected)
    // Re-exercise all recorded operations, including intermediate fields not
    // exposed by the final tool. Never pass the holdout into this replay.
    const plan = await withClient(source, grant, async (c) => {
      const plan = await planWorkflow(c, workflow)
      for (const trace of traces)
        for (const s of trace.steps) {
          const result = await call(c, s.tool, s.input)
          if (!same(result, s.output)) throw new Error('TRACE_REPLAY')
        }
      return plan
    }).catch(() => {
      throw new Error('TRACE_REPLAY')
    })
    await app.recheck()
    const temp = await mkdtemp(join(root, '.any2mcp-teach-'))
    try {
      const stage = join(temp, 'bundle')
      const recordedCalls = traces.reduce((n, t) => n + t.steps.length, 0)
      const { report } = await deploy(project, workflow, selected, grant, stage, dest, {
        plan,
        recording: {
          approved: tools.length,
          catalogPin: policy.pin,
          training: traces.length,
          heldOut: 1,
          recordedCalls,
          replayedCalls: recordedCalls,
          evidence,
        },
      })
      await app.recheck()
      if (exampleFile) {
        // Opt-in fixtures stay outside the consumer bundle. Install only a
        // complete file, without replacing any existing review material.
        const from = join(temp, 'examples.json')
        const to = join(root, exampleFile)
        await writeFile(from, receipt, { mode: 0o600, flag: 'wx' })
        const file = await lstat(from)
        await app.recheck()
        await link(from, to).catch(() => {
          throw new Error('TRACE_EXAMPLES_SAVE')
        })
        try {
          await publish(stage, dest)
        } catch (e) {
          const current = await lstat(to).catch(() => undefined)
          if (current?.ino === file.ino && current.dev === file.dev) await unlink(to)
          throw e
        }
      } else await publish(stage, dest)
      discard(true)
      const { pin, mode, verification } = report
      return {
        name,
        pin,
        mode,
        verification,
        config: name + '/mcp.json',
        ...(exampleFile ? { exampleFile } : {}),
      }
    } finally {
      await rm(temp, { recursive: true, force: true })
    }
  }
  return {
    list: app.list,
    recheck: app.recheck,
    begin,
    step,
    finish,
    discard,
    preview,
    create,
    check: (name: string, pin: string, examples: Pick<Trace, 'input' | 'output'>[]) =>
      app.invoke({ name, pin }, undefined, examples, true),
    run: (name: string, pin: string, input: Row) =>
      app.invoke({ name, pin }, input, undefined, true),
  }
}
