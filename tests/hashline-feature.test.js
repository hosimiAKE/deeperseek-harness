import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { DEFAULT_CONFIG, hashlineFeature, validateHashlineConfig } from '../src/features/hashline/index.js'
import { fileRevision, formatAnchor, hashLine } from '../src/hashline/engine.js'

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'deeperseek-harness-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

function versionOfBuffer(buffer) {
  return `v:${createHash('sha256').update(buffer).digest('hex')}`
}

function makeFakeFs(root, options = {}) {
  const writes = []
  const fsApi = {
    sandboxMode: options.sandboxMode,
    writes,
    readTextCalls: 0,
    streamTextCalls: 0,
    beforeWrite: undefined,
    onStreamChunk: undefined,
    streamChunkSize: options.streamChunkSize ?? 5,
    async resolve(input, opts = {}) {
      const base = opts.cwd ?? root
      const absolute = path.resolve(base, input)
      return { targetKey: absolute, displayPath: absolute }
    },
    processPath(target) {
      return target.targetKey
    },
    async stat(target) {
      try {
        const stat = await fs.stat(target.targetKey)
        if (stat.isFile()) {
          return { type: 'file', size: stat.size, version: versionOfBuffer(await fs.readFile(target.targetKey)) }
        }
        return { type: stat.isDirectory() ? 'directory' : 'other', size: stat.size, version: 'dir:1' }
      } catch (error) {
        if (error.code === 'ENOENT') return undefined
        throw error
      }
    },
    async readText(target) {
      fsApi.readTextCalls += 1
      return fs.readFile(target.targetKey, 'utf8')
    },
    async streamText(target) {
      fsApi.streamTextCalls += 1
      const content = await fs.readFile(target.targetKey, 'utf8')
      const units = Array.from(content)
      const chunkSize = fsApi.streamChunkSize
      async function* chunks() {
        for (let i = 0; i < units.length; i += chunkSize) {
          yield units.slice(i, i + chunkSize).join('')
          if (typeof fsApi.onStreamChunk === 'function') await fsApi.onStreamChunk()
        }
      }
      return chunks()
    },
    async writeText(target, content, expected, _signal, policy) {
      writes.push({ target: target.targetKey, content, expected, policy })
      if (typeof fsApi.beforeWrite === 'function') await fsApi.beforeWrite(target, content)
      if (policy?.mode === 'read-only') {
        const error = new Error('sandbox denied')
        error.code = 'FS_SANDBOX_DENIED'
        throw error
      }
      let before = null
      try {
        before = await fs.readFile(target.targetKey)
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      if (expected?.kind === 'replaceIfVersion') {
        const actual = before === null ? undefined : versionOfBuffer(before)
        if (actual !== expected.version) {
          const error = new Error(`stale version for ${target.displayPath}`)
          error.code = before === null ? 'FS_NOT_FOUND' : 'FS_STALE_VERSION'
          throw error
        }
      }
      if (expected?.kind === 'createIfAbsent' && before !== null) {
        const error = new Error('already exists')
        error.code = 'FS_ALREADY_EXISTS'
        throw error
      }
      await fs.mkdir(path.dirname(target.targetKey), { recursive: true })
      await fs.writeFile(target.targetKey, content, 'utf8')
      return {
        operation: before === null ? 'create' : 'update',
        version: versionOfBuffer(Buffer.from(content)),
        before: before === null ? null : before.toString('utf8'),
        after: content,
      }
    },
  }
  return fsApi
}

function makeFakeSandbox() {
  const calls = { validate: [], approve: [], remotePolicy: [] }
  const wider = {
    'read-only': ['workspace-write', 'danger-full-access'],
    'workspace-write': ['danger-full-access'],
  }
  return {
    calls,
    validateEscalationArgs(mode, justification) {
      calls.validate.push({ mode, justification })
      if (mode !== undefined && justification === undefined) throw new Error('invalid escalation: sandbox_permissions requires a justification')
      if (justification !== undefined && mode === undefined) throw new Error('invalid escalation: justification is only valid together with sandbox_permissions')
      if (justification !== undefined && justification.trim().length === 0) throw new Error('invalid justification: expected a non-empty sentence')
    },
    async approveEscalation(request, approval) {
      calls.approve.push({ request, approval })
      const { requestedMode: mode, effectiveMode, subject, justification, host } = request
      if (mode === effectiveMode || (wider[mode] ?? []).includes(effectiveMode)) return effectiveMode
      if (!(wider[effectiveMode] ?? []).includes(mode)) throw new Error(`unsupported sandbox escalation from "${effectiveMode}" to "${mode}"`)
      if (approval.approver === undefined) throw new Error(`sandbox escalation to "${mode}" requires approval, but no approval service is composed`)
      if (approval.agent === undefined) throw new Error(`sandbox escalation to "${mode}" requires approval, but the call has no agent to route it through`)
      const outcome = await approval.approver.request({
        agent: approval.agent,
        toolName: approval.toolName,
        callId: approval.callId,
        reason: host === undefined
          ? `escalate sandbox to ${mode}: ${justification}`
          : `escalate sandbox to ${mode} on ${host.name} in ${host.directory}: ${justification}`,
      })
      if (outcome === 'allowed-once') return mode
      if (outcome === 'rejected') throw new Error(`the user rejected escalating this ${subject} to "${mode}"`)
      if (outcome === 'cancelled') throw new Error(`approval for escalating to "${mode}" was cancelled`)
      throw new Error(`sandbox escalation to "${mode}" requires approval, but no approval channel is available`)
    },
    async remoteSandboxPolicy(policy, directory, defaultDirectory) {
      calls.remotePolicy.push({ policy, directory })
      if (policy === undefined) return undefined
      if (directory !== undefined) return { mode: policy.mode, workspaceRoot: directory }
      if (policy.mode === 'danger-full-access') return undefined
      return { mode: policy.mode, workspaceRoot: await defaultDirectory() }
    },
    sandboxDenialMarker(mode) {
      return `[sandbox: file access denied under ${mode} mode]`
    },
    escalationHintMarker(subject) {
      return `[sandbox: escalation available — retry this exact ${subject} once ...]`
    },
  }
}

function makeRuntime(overrides = {}) {
  const sandbox = overrides.sandbox ?? makeFakeSandbox()
  return {
    sandbox,
    loadSandbox: overrides.loadSandbox ?? (async () => sandbox),
    loadExecHostFiles: overrides.loadExecHostFiles ?? (async () => { throw new Error('unexpected exec-host module load') }),
  }
}

function makeAgentCtx(root, options = {}) {
  const fakeFs = makeFakeFs(root, options)
  const registered = new Map()
  const restrictions = []
  const observed = []
  const waterfallCalls = []
  const scopeCleanups = []
  const builtins = new Map(['read', 'write', 'edit', 'apply_patch', 'bash'].map(name => [name, { name, builtin: true }]))
  const ctx = {
    fs: fakeFs,
    workingDirectory: { async ensure() { return root } },
    emit(event, target, observation, exec) {
      observed.push({ event, target: target.targetKey, observation, exec })
    },
    async waterfall(event, _target, _exec, fallback) {
      waterfallCalls.push(event)
      if (typeof ctx.onWaterfall === 'function') return ctx.onWaterfall(event, fallback)
      return fallback()
    },
    get(name) {
      if (name === 'sandboxPolicy') return ctx.sandboxPolicy
      if (name === 'approval') return ctx.approval
      if (name === 'execHosts') return ctx.execHosts
      return undefined
    },
    sandboxPolicy: options.sandboxPolicy,
    approval: options.approval,
    execHosts: options.execHosts,
    effect(fn) {
      const cleanup = fn()
      let done = false
      const dispose = () => {
        if (done) return
        done = true
        if (typeof cleanup === 'function') cleanup()
      }
      scopeCleanups.push(dispose)
      return dispose
    },
    tools: {
      register(definition) {
        if (registered.has(definition.name)) throw new Error(`tool "${definition.name}" is already registered in this scope`)
        registered.set(definition.name, definition)
        return () => { if (registered.get(definition.name) === definition) registered.delete(definition.name) }
      },
      restrict(filter) {
        const record = { ...filter, active: true }
        restrictions.push(record)
        return () => { record.active = false }
      },
      get(name) {
        return registered.get(name) ?? builtins.get(name)
      },
      getAll() {
        const names = new Map([...builtins].map(([name, tool]) => [name, tool]))
        for (const restriction of restrictions) {
          if (!restriction.active) continue
          for (const name of restriction.deny ?? []) names.delete(name)
        }
        for (const [name, tool] of registered) names.set(name, tool)
        return [...names.values()]
      },
    },
    scopeCleanups,
    registered,
    restrictions,
    observed,
    waterfallCalls,
    builtins,
  }
  return ctx
}

function makeAgent(ctx, id = 'agent-1') {
  return { id, ctx, session: { id: 'session-1' } }
}

const silentLogger = { debug() {}, info() {}, warn() {}, error() {} }

function install(ctx, agent, overrides = {}, runtime = makeRuntime()) {
  const config = { ...DEFAULT_CONFIG, ...overrides }
  validateHashlineConfig(config)
  const teardown = hashlineFeature.installAgent({
    ctx, agent, agentCtx: ctx, config, logger: silentLogger, runtime,
  })
  return { config, teardown, runtime, read: ctx.registered.get('read'), edit: ctx.registered.get('edit') }
}

function execFor(agent, extra = {}) {
  return { agent, signal: new AbortController().signal, host: undefined, ...extra }
}

function execOn(agent, host) {
  return execFor(agent, { host })
}

function editWith(seen, edits, extra = {}) {
  return { file_path: 'sample.txt', file_revision: seen.fileRevision, edits, ...extra }
}

test('hashline installs read/edit per Agent, hides apply_patch, and restores on teardown', async t => {
  const root = await tempDir(t)
  const ctx = makeAgentCtx(root)
  const agent = makeAgent(ctx)
  const { teardown, read, edit } = install(ctx, agent)

  assert.equal(read.name, 'read')
  assert.equal(edit.name, 'edit')
  assert.ok(ctx.registered.has('read') && ctx.registered.has('edit'))
  assert.deepEqual(ctx.restrictions.filter(r => r.active), [{ deny: ['apply_patch'], active: true }])
  assert.ok(ctx.tools.getAll().some(tool => tool.name === 'write'))
  assert.ok(ctx.tools.getAll().some(tool => tool.name === 'bash'))
  assert.equal(ctx.tools.getAll().some(tool => tool.name === 'apply_patch'), false)
  assert.equal(ctx.tools.getAll().filter(tool => tool.name === 'read').length, 1)

  const ctx2 = makeAgentCtx(root)
  install(ctx2, makeAgent(ctx2, 'agent-2'), { hideApplyPatch: false })
  assert.equal(ctx2.restrictions.filter(r => r.active).length, 0)
  assert.ok(ctx2.tools.getAll().some(tool => tool.name === 'apply_patch'))

  teardown()
  assert.equal(ctx.registered.size, 0)
  assert.equal(ctx.restrictions.filter(r => r.active).length, 0)
  assert.ok(ctx.tools.getAll().some(tool => tool.name === 'apply_patch'))
  assert.equal(ctx.tools.getAll().find(tool => tool.name === 'read').builtin, true)
  teardown()
  assert.equal(ctx.registered.size, 0)
})

test('read streams the file, returns anchors plus file_revision, and renders bounded output', async t => {
  const root = await tempDir(t)
  const file = path.join(root, 'sample.txt')
  await fs.writeFile(file, 'alpha\nbeta\ngamma\n', 'utf8')
  const ctx = makeAgentCtx(root)
  const agent = makeAgent(ctx)
  const { read } = install(ctx, agent)

  const value = await read.execute({ file_path: 'sample.txt' }, execFor(agent))
  assert.equal(value.path, file)
  assert.equal(value.offset, 1)
  assert.equal(value.totalLines, 3)
  assert.equal(value.truncatedByBytes, false)
  assert.equal(value.fileRevision, fileRevision('alpha\nbeta\ngamma\n'))
  assert.equal(ctx.fs.readTextCalls, 0, 'read must not use the whole-file readText path')
  assert.equal(ctx.fs.streamTextCalls, 1)
  assert.deepEqual(value.lines, [
    { number: 1, text: 'alpha', anchor: formatAnchor(1, 'alpha') },
    { number: 2, text: 'beta', anchor: formatAnchor(2, 'beta') },
    { number: 3, text: 'gamma', anchor: formatAnchor(3, 'gamma') },
  ])
  const text = read.output.render({ file_path: 'sample.txt' }, value)[0].text
  assert.ok(text.startsWith(`<path>${file}</path>\n<type>file</type>\n<content>\n`))
  assert.ok(text.includes(`${formatAnchor(2, 'beta')}|beta`))
  assert.ok(text.endsWith(`(End of file - total 3 lines)\nfile_revision: ${value.fileRevision}\n</content>`))
  const meta = read.output.presentationMeta({ file_path: 'sample.txt' }, value)
  assert.deepEqual(meta, {
    path: file,
    offset: 1,
    lines: [
      { number: 1, text: 'alpha' },
      { number: 2, text: 'beta' },
      { number: 3, text: 'gamma' },
    ],
    totalLines: 3,
  })
  assert.equal(ctx.observed.length, 1)
  assert.equal(ctx.observed[0].event, 'fs/observed')
  assert.equal(ctx.observed[0].observation.kind, 'present')
  assert.match(ctx.observed[0].observation.version, /^v:/)

  const page = await read.execute({ file_path: 'sample.txt', offset: 2, limit: 1 }, execFor(agent))
  assert.deepEqual(page.lines.map(line => line.number), [2])
  assert.equal(page.fileRevision, value.fileRevision)
  const pageText = read.output.render({ file_path: 'sample.txt', offset: 2, limit: 1 }, page)[0].text
  assert.ok(pageText.includes('(Showing lines 2-2 of 3. Use offset=3 to continue.)'))
  assert.ok(pageText.endsWith(`file_revision: ${value.fileRevision}\n</content>`))

  await assert.rejects(read.execute({}, execFor(agent)), /file_path must be a non-empty string/)
  await assert.rejects(read.execute({ file_path: 'sample.txt', limit: 100000 }, execFor(agent)), /limit must be less than or equal to 2000/)
  await assert.rejects(read.execute({ file_path: 'missing.txt' }, execFor(agent)), /cannot read "missing.txt": not found/)
  await assert.rejects(read.execute({ file_path: '.' }, execFor(agent)), /not a regular file/)
})

test('read rejects a file that changes while its stream is being consumed', async t => {
  const root = await tempDir(t)
  const file = path.join(root, 'changing.txt')
  await fs.writeFile(file, 'one\ntwo\n', 'utf8')
  const ctx = makeAgentCtx(root, { streamChunkSize: 2 })
  const agent = makeAgent(ctx)
  const { read } = install(ctx, agent)
  let mutated = false
  ctx.fs.onStreamChunk = async () => {
    if (mutated) return
    mutated = true
    await fs.writeFile(file, 'one\nCHANGED\n', 'utf8')
  }
  await assert.rejects(read.execute({ file_path: 'changing.txt' }, execFor(agent)), /changed while it was being read; retry read/)
  assert.equal(ctx.fs.readTextCalls, 0)
  assert.equal(ctx.observed.length, 0)
  assert.equal(await fs.readFile(file, 'utf8'), 'one\nCHANGED\n')
})

test('read streams large files with bounded output and a consistent revision', async t => {
  const root = await tempDir(t)
  const file = path.join(root, 'large.txt')
  const lines = Array.from({ length: 5000 }, (_, i) => `row ${i + 1} ${'x'.repeat(i % 17)}`)
  await fs.writeFile(file, `${lines.join('\n')}\n`, 'utf8')
  const ctx = makeAgentCtx(root, { streamChunkSize: 37 })
  const agent = makeAgent(ctx)
  const { read } = install(ctx, agent)

  const value = await read.execute({ file_path: 'large.txt', offset: 4998, limit: 2 }, execFor(agent))
  assert.equal(value.totalLines, 5000)
  assert.deepEqual(value.lines.map(line => line.number), [4998, 4999])
  assert.equal(value.lines[0].anchor, formatAnchor(4998, lines[4997]))
  assert.equal(value.lines[1].anchor, formatAnchor(4999, lines[4998]))
  assert.equal(value.fileRevision, fileRevision(`${lines.join('\n')}\n`))
  assert.equal(ctx.fs.readTextCalls, 0)
  assert.equal(ctx.fs.streamTextCalls, 1)
})

test('edit applies an anchor batch atomically, returns a fresh revision, and supports follow-up edits', async t => {
  const root = await tempDir(t)
  const file = path.join(root, 'sample.txt')
  await fs.writeFile(file, 'alpha\nbeta\ngamma\n', 'utf8')
  const ctx = makeAgentCtx(root)
  const agent = makeAgent(ctx)
  const { read, edit } = install(ctx, agent)

  const readValue = await read.execute({ file_path: 'sample.txt' }, execFor(agent))
  const a1 = readValue.lines[0].anchor
  const a2 = readValue.lines[1].anchor
  const args = editWith(readValue, [
    { type: 'replace', start: a2, content: 'BETA\nbeta-2' },
    { type: 'insert_after', anchor: a1, content: 'alpha-2' },
    { type: 'append', content: 'omega' },
  ])
  const value = await edit.execute(args, execFor(agent))

  assert.equal(value.path, file)
  assert.equal(value.editCount, 3)
  assert.equal(value.linesAdded, 4)
  assert.equal(value.linesRemoved, 1)
  assert.equal(value.lineDelta, 3)
  assert.equal(value.before, 'alpha\nbeta\ngamma\n')
  assert.equal(value.after, 'alpha\nalpha-2\nBETA\nbeta-2\ngamma\nomega\n')
  assert.equal(value.fileRevision, fileRevision(value.after))
  assert.notEqual(value.fileRevision, readValue.fileRevision)
  assert.equal(await fs.readFile(file, 'utf8'), value.after)

  assert.deepEqual(value.changedAnchors, [
    formatAnchor(2, 'alpha-2'),
    formatAnchor(3, 'BETA'),
    formatAnchor(4, 'beta-2'),
    formatAnchor(6, 'omega'),
  ])
  const summary = edit.output.render(args, value)[0].text
  assert.match(summary, /Updated .*sample\.txt: 3 edits \(\+4\/-1 lines\)\./)
  assert.match(summary, /Line counts changed by \+3/)
  assert.ok(summary.includes(`New anchors for changed lines: ${value.changedAnchors.join(' ')}`))
  assert.ok(summary.endsWith(`file_revision: ${value.fileRevision}`))

  const meta = edit.output.presentationMeta(args, value)
  assert.equal(meta.path, file)
  assert.equal(meta.diffs.length, 1)
  assert.ok(meta.diffs[0].oldText.includes('beta'))
  assert.ok(meta.diffs[0].newText.includes('BETA'))

  assert.equal(ctx.fs.writes.length, 1)
  assert.deepEqual(ctx.fs.writes[0].expected, {
    kind: 'replaceIfVersion',
    version: ctx.observed[0].observation.version,
  })
  assert.equal(ctx.fs.writes[0].policy, undefined)
  assert.ok(ctx.waterfallCalls.includes('fs/write-intent'))

  const second = await edit.execute({
    file_path: 'sample.txt',
    file_revision: value.fileRevision,
    edits: [{ type: 'replace', start: value.changedAnchors[1], content: 'BETA2' }],
  }, execFor(agent))
  assert.equal(second.lineDelta, 0)
  assert.equal(second.fileRevision, fileRevision(second.after))
  assert.equal(await fs.readFile(file, 'utf8'), 'alpha\nalpha-2\nBETA2\nbeta-2\ngamma\nomega\n')
  assert.ok(second.changedAnchors[0].startsWith('3#'))
})

test('edit appends to an empty file and rejects a no-op batch without writing', async t => {
  const root = await tempDir(t)
  const file = path.join(root, 'empty.txt')
  await fs.writeFile(file, '', 'utf8')
  const ctx = makeAgentCtx(root)
  const agent = makeAgent(ctx)
  const { read, edit } = install(ctx, agent)

  const empty = await read.execute({ file_path: 'empty.txt' }, execFor(agent))
  assert.equal(empty.totalLines, 0)
  assert.deepEqual(empty.lines, [])
  assert.equal(empty.fileRevision, fileRevision(''))
  assert.match(read.output.render({ file_path: 'empty.txt' }, empty)[0].text, /\(End of file - total 0 lines\)\nfile_revision: r1-/)

  const added = await edit.execute(editWith(empty, [{ type: 'append', content: 'first\nsecond\n' }], { file_path: 'empty.txt' }), execFor(agent))
  assert.equal(added.after, 'first\nsecond')
  assert.deepEqual(added.changedAnchors, [formatAnchor(1, 'first'), formatAnchor(2, 'second')])
  assert.equal(await fs.readFile(file, 'utf8'), 'first\nsecond')

  const writesBefore = ctx.fs.writes.length
  await assert.rejects(edit.execute(editWith(added, [{ type: 'replace', start: added.changedAnchors[0], content: 'first' }], { file_path: 'empty.txt' }), execFor(agent)), /no changes/)
  assert.equal(ctx.fs.writes.length, writesBefore)
  assert.equal(await fs.readFile(file, 'utf8'), 'first\nsecond')
})

test('file_revision rejects a change anywhere, including the interior of a multi-line replacement', async t => {
  const root = await tempDir(t)
  const file = path.join(root, 'sample.txt')
  await fs.writeFile(file, 'one\ntwo\nthree\n', 'utf8')
  const ctx = makeAgentCtx(root)
  const agent = makeAgent(ctx)
  const { read, edit } = install(ctx, agent)
  const seen = await read.execute({ file_path: 'sample.txt' }, execFor(agent))

  // Only line 2 changes; the start/end anchors of the 1..3 replacement still match.
  await fs.writeFile(file, 'one\nTWO-external\nthree\n', 'utf8')
  await assert.rejects(edit.execute(editWith(seen, [{
    type: 'replace', start: seen.lines[0].anchor, end: seen.lines[2].anchor, content: 'X\nY\nZ',
  }]), execFor(agent)), /stale file_revision .*re-read the file before editing/)
  assert.equal(await fs.readFile(file, 'utf8'), 'one\nTWO-external\nthree\n')
  assert.equal(ctx.fs.writes.length, 0)

  // Passing no revision at all is rejected as invalid arguments.
  await assert.rejects(edit.execute({ file_path: 'sample.txt', edits: [{ type: 'append', content: 'x' }] }, execFor(agent)), /file_revision is required/)
})

test('a matching revision still requires valid anchors, disjoint ranges, and a valid edit shape', async t => {
  const root = await tempDir(t)
  const file = path.join(root, 'sample.txt')
  await fs.writeFile(file, 'one\ntwo\nthree\n', 'utf8')
  const ctx = makeAgentCtx(root)
  const agent = makeAgent(ctx)
  const { read, edit } = install(ctx, agent)
  const seen = await read.execute({ file_path: 'sample.txt' }, execFor(agent))

  const wrongAnchor = formatAnchor(2, 'not the line')
  await assert.rejects(edit.execute(editWith(seen, [{ type: 'replace', start: wrongAnchor, content: 'TWO' }]), execFor(agent)), /stale .*re-read the file before editing/)

  const batch = editWith(seen, [
    { type: 'replace', start: seen.lines[0].anchor, content: 'ONE' },
    { type: 'delete', start: seen.lines[1].anchor, end: seen.lines[2].anchor },
    { type: 'replace', start: seen.lines[0].anchor, content: 'overlap' },
  ])
  await assert.rejects(edit.execute(batch, execFor(agent)), /overlaps/)
  assert.equal(await fs.readFile(file, 'utf8'), 'one\ntwo\nthree\n')
  assert.equal(ctx.fs.writes.length, 0)

  await assert.rejects(edit.execute(editWith(seen, []), execFor(agent)), /non-empty array/)
  await assert.rejects(edit.execute(editWith(seen, [{ type: 'bogus' }]), execFor(agent)), /type must be one of/)
  await assert.rejects(edit.execute({ ...editWith(seen, [{ type: 'append', content: 'x' }]), extra: 1 }, execFor(agent)), /unexpected field "extra"/)
  await assert.rejects(edit.execute({ ...editWith(seen, [{ type: 'append', content: 'x' }]), file_path: 'missing.txt' }, execFor(agent)), /not found/)
  await assert.rejects(edit.execute({ file_path: 'sample.txt', old_string: 'one', new_string: 'ONE' }, execFor(agent)), /hashline anchors, not old_string\/new_string/)
})

test('a concurrent write between internal read and writeText is rejected by the version guard', async t => {
  const root = await tempDir(t)
  const file = path.join(root, 'race.txt')
  await fs.writeFile(file, 'one\ntwo\n', 'utf8')
  const ctx = makeAgentCtx(root)
  const agent = makeAgent(ctx)
  const { read, edit } = install(ctx, agent)
  const seen = await read.execute({ file_path: 'race.txt' }, execFor(agent))

  ctx.fs.beforeWrite = async () => {
    await fs.writeFile(file, 'one\nEXTERNAL\n', 'utf8')
  }
  await assert.rejects(edit.execute(editWith(seen, [{ type: 'replace', start: seen.lines[1].anchor, content: 'TWO' }], { file_path: 'race.txt' }), execFor(agent)), /file changed after hashline read it/)
  assert.equal(await fs.readFile(file, 'utf8'), 'one\nEXTERNAL\n')
  assert.equal(ctx.fs.writes.length, 1)
  assert.equal(ctx.fs.writes[0].expected.kind, 'replaceIfVersion')
})

test('sandbox policy is passed through; denial returns the marker and escalation hint without writing', async t => {
  const root = await tempDir(t)
  const file = path.join(root, 'readonly.txt')
  await fs.writeFile(file, 'alpha\nbeta\n', 'utf8')
  const policy = { mode: 'read-only', workspaceRoot: root }
  const ctx = makeAgentCtx(root, {
    sandboxMode: 'workspace-write',
    sandboxPolicy: { resolve: request => { assert.equal(request.session.id, 'session-1'); return policy } },
  })
  const agent = makeAgent(ctx)
  const runtime = makeRuntime()
  const { read, edit } = install(ctx, agent, {}, runtime)
  const seen = await read.execute({ file_path: 'readonly.txt' }, execFor(agent))

  await assert.rejects(edit.execute(editWith(seen, [{ type: 'replace', start: seen.lines[0].anchor, content: 'ALPHA' }], { file_path: 'readonly.txt' }), execFor(agent)), error => {
    assert.match(error.message, /\[sandbox: file access denied under read-only mode\]/)
    assert.match(error.message, /\[sandbox: escalation available — retry this exact operation once/)
    return true
  })
  assert.equal(ctx.fs.writes.length, 1)
  assert.equal(ctx.fs.writes[0].policy, policy)
  assert.equal(await fs.readFile(file, 'utf8'), 'alpha\nbeta\n')
})

test('edit escalation fields validate pairing, request approval, and apply the granted mode for one call', async t => {
  const root = await tempDir(t)
  const file = path.join(root, 'sample.txt')
  await fs.writeFile(file, 'alpha\nbeta\n', 'utf8')
  const standing = { mode: 'workspace-write', workspaceRoot: root }
  const approval = {
    requests: [],
    async request(request) {
      this.requests.push(request)
      return approval.outcome ?? 'allowed-once'
    },
  }
  const ctx = makeAgentCtx(root, {
    sandboxMode: 'workspace-write',
    sandboxPolicy: { resolve: () => standing },
    approval,
  })
  const agent = makeAgent(ctx)
  const runtime = makeRuntime()
  const { read, edit } = install(ctx, agent, {}, runtime)
  const seen = await read.execute({ file_path: 'sample.txt' }, execFor(agent))

  await assert.rejects(edit.execute(editWith(seen, [{ type: 'replace', start: seen.lines[0].anchor, content: 'ALPHA' }], {
    sandbox_permissions: 'danger-full-access',
  }), execFor(agent)), /sandbox_permissions requires a justification/)
  assert.equal(ctx.fs.writes.length, 0)

  await assert.rejects(edit.execute(editWith(seen, [{ type: 'replace', start: seen.lines[0].anchor, content: 'ALPHA' }], {
    justification: 'why only',
  }), execFor(agent)), /justification is only valid together with sandbox_permissions/)
  assert.equal(ctx.fs.writes.length, 0)

  const granted = await edit.execute(editWith(seen, [{ type: 'replace', start: seen.lines[0].anchor, content: 'ALPHA' }], {
    sandbox_permissions: 'danger-full-access',
    justification: 'the file must be updated outside the workspace root',
  }), execFor(agent))
  assert.equal(granted.after, 'ALPHA\nbeta\n')
  assert.equal(ctx.fs.writes.length, 1)
  assert.equal(ctx.fs.writes[0].policy.mode, 'danger-full-access')
  assert.equal(ctx.fs.writes[0].policy.workspaceRoot, root)
  assert.equal(approval.requests.length, 1)
  assert.equal(approval.requests[0].toolName, 'edit')
  assert.match(approval.requests[0].reason, /escalate sandbox to danger-full-access: the file must be updated/)
  assert.equal(runtime.sandbox.calls.approve.length, 1)

  // The schema advertises both fields when the mounted filesystem confines writes.
  assert.deepEqual(edit.parameters.properties.sandbox_permissions.enum, ['workspace-write', 'danger-full-access'])
  assert.equal(edit.parameters.required.includes('file_revision'), true)
})

test('rejected or unavailable approval leaves the file unchanged; same-mode escalation needs no approval', async t => {
  const root = await tempDir(t)
  const file = path.join(root, 'sample.txt')
  await fs.writeFile(file, 'alpha\n', 'utf8')
  const approval = {
    requests: [],
    outcome: 'rejected',
    async request(request) {
      this.requests.push(request)
      return this.outcome
    },
  }
  const ctx = makeAgentCtx(root, {
    sandboxMode: 'workspace-write',
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: root }) },
    approval,
  })
  const agent = makeAgent(ctx)
  const runtime = makeRuntime()
  const { read, edit } = install(ctx, agent, {}, runtime)
  const seen = await read.execute({ file_path: 'sample.txt' }, execFor(agent))
  await assert.rejects(edit.execute(editWith(seen, [{ type: 'append', content: 'x' }], {
    file_path: 'sample.txt',
    sandbox_permissions: 'danger-full-access',
    justification: 'write outside root',
  }), execFor(agent)), /rejected escalating this operation/)
  assert.equal(ctx.fs.writes.length, 0)

  // If the standing mode is already the requested mode, no justification/approval is required.
  const fullRoot = await tempDir(t)
  await fs.writeFile(path.join(fullRoot, 'full.txt'), 'full\n', 'utf8')
  const fullCtx = makeAgentCtx(fullRoot, {
    sandboxMode: 'workspace-write',
    sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access', workspaceRoot: fullRoot }) },
    approval: { async request() { throw new Error('must not ask') } },
  })
  const fullAgent = makeAgent(fullCtx)
  const { read: fullRead, edit: fullEdit } = install(fullCtx, fullAgent, {}, makeRuntime())
  const fullSeen = await fullRead.execute({ file_path: 'full.txt' }, execFor(fullAgent))
  const fullResult = await fullEdit.execute(editWith(fullSeen, [{ type: 'append', content: 'next' }], {
    file_path: 'full.txt', sandbox_permissions: 'danger-full-access',
  }), execFor(fullAgent))
  assert.equal(fullResult.after, 'full\nnext\n')
  assert.equal(fullCtx.fs.writes[0].policy.mode, 'danger-full-access')
})

test('escalation fields are rejected when the composition has no confining filesystem', async t => {
  const root = await tempDir(t)
  const file = path.join(root, 'sample.txt')
  await fs.writeFile(file, 'one\n', 'utf8')
  const ctx = makeAgentCtx(root)
  const agent = makeAgent(ctx)
  const { read, edit } = install(ctx, agent)
  const seen = await read.execute({ file_path: 'sample.txt' }, execFor(agent))

  assert.equal(edit.parameters.properties.sandbox_permissions, undefined)
  await assert.rejects(edit.execute(editWith(seen, [{ type: 'append', content: 'x' }], {
    sandbox_permissions: 'workspace-write', justification: 'try',
  }), execFor(agent)), /not available in this composition/)
  assert.equal(ctx.fs.writes.length, 0)
})

test('editMaxFileBytes blocks oversized atomic edits while streaming read still works', async t => {
  const root = await tempDir(t)
  const file = path.join(root, 'big.txt')
  const text = `${Array.from({ length: 40 }, (_, i) => `line ${i} ${'x'.repeat(20)}`).join('\n')}\n`
  await fs.writeFile(file, text, 'utf8')
  const ctx = makeAgentCtx(root)
  const agent = makeAgent(ctx)
  const { read, edit } = install(ctx, agent, { editMaxFileBytes: 128 })
  const seen = await read.execute({ file_path: 'big.txt' }, execFor(agent))
  assert.equal(seen.totalLines, 40)
  assert.equal(seen.fileRevision, fileRevision(text))

  await assert.rejects(edit.execute(editWith(seen, [{ type: 'replace', start: seen.lines[0].anchor, content: 'new' }], { file_path: 'big.txt' }), execFor(agent)), /file is too large for atomic hashline edit/)
  assert.equal(ctx.fs.readTextCalls, 0)
  assert.equal(ctx.fs.writes.length, 0)
  assert.equal(await fs.readFile(file, 'utf8'), text)
})

function makeExecHostFixture(remoteRoot) {
  const capabilitiesCalls = []
  const registry = {
    handles: [],
    handle(value) {
      assert.equal(typeof value, 'string')
      assert.notEqual(value.length, 0)
      this.handles.push(value)
      return value
    },
    get(handle) {
      return { handle, displayName: 'Test SSH' }
    },
    async capabilities(handle, options) {
      capabilitiesCalls.push({ handle, hasSignal: options.signal instanceof AbortSignal })
      return { platform: 'linux', cwd: remoteRoot, home: '/home/dev', sandbox: { runners: [], enforcement: 'none' } }
    },
    capabilitiesCalls,
  }
  return registry
}

test('exec.host reads and edits through ExecHostFiles and maps the write policy to the remote root', async t => {
  const localRoot = await tempDir(t)
  const remoteRoot = await tempDir(t)
  const remoteFile = path.join(remoteRoot, 'remote.txt')
  await fs.writeFile(remoteFile, 'remote one\nremote two\n', 'utf8')
  const remoteFs = makeFakeFs(remoteRoot)
  const registry = makeExecHostFixture(remoteRoot)
  const classes = []
  class FakeExecHostFiles {
    constructor(reg) {
      assert.equal(reg, registry)
      this.filesCalls = []
      classes.push(this)
    }
    files(handle) {
      this.filesCalls.push(handle)
      return remoteFs
    }
  }
  const runtime = makeRuntime({ loadExecHostFiles: async () => ({ ExecHostFiles: FakeExecHostFiles }) })
  const ctx = makeAgentCtx(localRoot, {
    sandboxMode: 'workspace-write',
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: localRoot, additionalWritableRoots: ['/local-extra'], sessionId: 'local-session' }) },
    execHosts: registry,
  })
  const agent = makeAgent(ctx)
  const { read, edit } = install(ctx, agent, {}, runtime)
  const host = { id: 'ssh-test', cwd: remoteRoot }

  const seen = await read.execute({ file_path: 'remote.txt' }, execOn(agent, host))
  assert.equal(seen.path, remoteFile)
  assert.equal(seen.totalLines, 2)
  assert.equal(seen.fileRevision, fileRevision('remote one\nremote two\n'))
  assert.equal(ctx.fs.streamTextCalls, 0)
  assert.equal(remoteFs.streamTextCalls, 1)
  assert.equal(classes.length, 1)
  assert.deepEqual(classes[0].filesCalls, ['ssh-test'])
  assert.deepEqual(registry.handles, ['ssh-test'])

  const result = await edit.execute(editWith(seen, [{ type: 'replace', start: seen.lines[0].anchor, content: 'REMOTE' }], { file_path: 'remote.txt' }), execOn(agent, host))
  assert.equal(result.path, remoteFile)
  assert.equal(result.after, 'REMOTE\nremote two\n')
  assert.equal(await fs.readFile(remoteFile, 'utf8'), 'REMOTE\nremote two\n')
  assert.equal(remoteFs.writes.length, 1)
  assert.deepEqual(remoteFs.writes[0].policy, { mode: 'workspace-write', workspaceRoot: remoteRoot })
  assert.equal(ctx.fs.writes.length, 0)
  assert.equal(runtime.sandbox.calls.remotePolicy.length, 1)
  assert.equal(runtime.sandbox.calls.remotePolicy[0].directory, remoteRoot)
  assert.equal(classes.length, 1, 'ExecHostFiles should be cached per registry')
})

test('execution host request without the ctx.execHosts registry fails explicitly', async t => {
  const root = await tempDir(t)
  const ctx = makeAgentCtx(root)
  const agent = makeAgent(ctx)
  const { read } = install(ctx, agent)
  await assert.rejects(read.execute({ file_path: 'x.txt' }, execOn(agent, { id: 'missing-host' })), /no ctx\.execHosts registry is available/)
})

test('remote escalation approval names the execution host and its directory', async t => {
  const localRoot = await tempDir(t)
  const remoteRoot = await tempDir(t)
  const remoteFile = path.join(remoteRoot, 'escalate.txt')
  await fs.writeFile(remoteFile, 'alpha\n', 'utf8')
  const remoteFs = makeFakeFs(remoteRoot)
  const registry = makeExecHostFixture(remoteRoot)
  class FakeExecHostFiles { files() { return remoteFs } }
  const runtime = makeRuntime({ loadExecHostFiles: async () => ({ ExecHostFiles: FakeExecHostFiles }) })
  const approval = {
    requests: [],
    async request(request) {
      this.requests.push(request)
      return 'allowed-once'
    },
  }
  const ctx = makeAgentCtx(localRoot, {
    sandboxMode: 'workspace-write',
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: localRoot }) },
    execHosts: registry,
    approval,
  })
  const agent = makeAgent(ctx)
  const { read, edit } = install(ctx, agent, {}, runtime)
  const host = { id: 'ssh-approval', cwd: remoteRoot }
  const seen = await read.execute({ file_path: 'escalate.txt' }, execOn(agent, host))
  const result = await edit.execute(editWith(seen, [{ type: 'append', content: 'beta' }], {
    file_path: 'escalate.txt',
    sandbox_permissions: 'danger-full-access',
    justification: 'remote deployment requires this write',
  }), execOn(agent, host))
  assert.equal(result.after, 'alpha\nbeta\n')
  assert.equal(remoteFs.writes[0].policy.mode, 'danger-full-access')
  assert.equal(runtime.sandbox.calls.approve[0].request.host.name, 'Test SSH')
  assert.equal(runtime.sandbox.calls.approve[0].request.host.directory, remoteRoot)
  assert.ok(approval.requests[0].reason.includes(`on Test SSH in ${remoteRoot}:`))
  assert.equal(ctx.fs.writes.length, 0)
})

test('maxEchoAnchors truncates echoed anchors; maxEdits rejects oversized batches', async t => {
  const root = await tempDir(t)
  const file = path.join(root, 'small.txt')
  await fs.writeFile(file, 'one\n', 'utf8')
  const ctx = makeAgentCtx(root)
  const agent = makeAgent(ctx)
  const { read, edit } = install(ctx, agent, { maxEchoAnchors: 1, maxEdits: 2 })
  const seen = await read.execute({ file_path: 'small.txt' }, execFor(agent))
  const value = await edit.execute(editWith(seen, [{ type: 'replace', start: seen.lines[0].anchor, content: 'A\nB\nC' }], { file_path: 'small.txt' }), execFor(agent))
  const rendered = edit.output.render({}, value)[0].text
  assert.ok(rendered.includes(`New anchors for changed lines: ${value.changedAnchors[0]}`))
  assert.ok(!rendered.includes(value.changedAnchors[1]))
  assert.match(rendered, /2 more changed anchors not shown; call read/)
  assert.ok(rendered.endsWith(`file_revision: ${value.fileRevision}`))
  await assert.rejects(edit.execute({
    file_path: 'small.txt',
    file_revision: value.fileRevision,
    edits: [{ type: 'append', content: 'x' }, { type: 'append', content: 'y' }, { type: 'append', content: 'z' }],
  }, execFor(agent)), /too many edits/)
})

test('tool execution uses injected plugin services instead of agentCtx service access', async t => {
  const root = await tempDir(t)
  await fs.writeFile(path.join(root, 'split.txt'), 'alpha\nbeta\n', 'utf8')
  const services = makeAgentCtx(root)
  const scope = {
    effect: services.effect,
    tools: services.tools,
    get fs() { throw new Error('agentCtx.fs must not be read') },
    get workingDirectory() { throw new Error('agentCtx.workingDirectory must not be read') },
    emit() { throw new Error('agentCtx.emit must not be called') },
    async waterfall() { throw new Error('agentCtx.waterfall must not be called') },
    get() { throw new Error('agentCtx.get must not be called') },
  }
  const agent = { id: 'agent-split', ctx: scope, session: { id: 'session-1' } }
  const teardown = hashlineFeature.installAgent({
    ctx: services, agent, agentCtx: scope, config: { ...DEFAULT_CONFIG }, logger: silentLogger, runtime: makeRuntime(),
  })
  const read = services.registered.get('read')
  const edit = services.registered.get('edit')
  const seen = await read.execute({ file_path: 'split.txt' }, execFor(agent))
  const updated = await edit.execute(editWith(seen, [{ type: 'replace', start: seen.lines[1].anchor, content: 'BETA' }], { file_path: 'split.txt' }), execFor(agent))
  assert.equal(updated.after, 'alpha\nBETA\n')
  assert.equal(await fs.readFile(path.join(root, 'split.txt'), 'utf8'), 'alpha\nBETA\n')
  teardown()
})
