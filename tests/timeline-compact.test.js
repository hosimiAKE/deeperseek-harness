import test from 'node:test'
import assert from 'node:assert/strict'

import { features } from '../src/features/index.js'
import {
  DEFAULT_CONFIG,
  resolveCompactionService,
  timelineCompactFeature,
  validateTimelineCompactConfig,
} from '../src/features/timeline-compact/index.js'
import {
  isTimelineUpdateRecord,
  TIMELINE_ALL_RECORD_TYPES,
  TIMELINE_TASK_RECORD_TYPES,
  TIMELINE_TRIGGER_MODES,
} from '../src/features/timeline-compact/triggers.js'

const settle = async () => {
  await Promise.resolve()
  await new Promise(resolve => setImmediate(resolve))
  await Promise.resolve()
}

function fakeHostCtx(options = {}) {
  const listeners = new Map()
  const calls = []
  return {
    calls,
    on(event, fn, opts) {
      calls.push([event, opts])
      let set = listeners.get(event)
      if (set === undefined) {
        set = new Set()
        listeners.set(event, set)
      }
      set.add(fn)
      return () => set.delete(fn)
    },
    emit(event, ...args) {
      for (const fn of [...(listeners.get(event) ?? [])]) fn(...args)
    },
    get(name) {
      if (name === 'agentPresets') return options.agentPresets
      if (name === 'compaction') return options.compaction
      return undefined
    },
    listenerCount(event) {
      return listeners.get(event)?.size ?? 0
    },
  }
}

function fakeAgent(ctx, options = {}) {
  const idle = { resolve: undefined }
  const agent = {
    id: options.id ?? 'agent-1',
    ctx,
    session: options.session ?? { id: 'session-1' },
    status: options.status ?? 'running',
    runMaintenance(task) { return task(new AbortController().signal) },
    whenIdle() {
      if (options.autoIdle !== false) return Promise.resolve()
      return new Promise(resolve => { idle.resolve = resolve })
    },
  }
  return { agent, releaseIdle: () => idle.resolve?.() }
}

function fakeCompaction(handler) {
  const calls = []
  return {
    calls,
    compactNow(agent, signal) {
      calls.push({ agent, signal })
      return handler === undefined
        ? Promise.resolve({ shadowedSeqs: [11, 12], shadowedTokenCount: 123 })
        : handler(agent, signal, calls.length)
    },
    compactIfNeeded() {
      throw new Error('timeline-triggered compaction must not use the threshold-based automatic path')
    },
  }
}

function fakeLogger() {
  const entries = []
  const make = level => message => entries.push([level, message])
  return { entries, debug: make('debug'), info: make('info'), warn: make('warn'), error: make('error') }
}

function setup(options = {}) {
  const compaction = options.compaction ?? fakeCompaction()
  const agentPresets = options.agentPresets ?? { serviceFor: (_agent, name) => name === 'compaction' ? compaction : undefined }
  const ctx = fakeHostCtx({ agentPresets, compaction: options.rootCompaction })
  const { agent, releaseIdle } = fakeAgent(ctx, options.agent)
  const logger = fakeLogger()
  const config = { ...DEFAULT_CONFIG, ...(options.config ?? {}) }
  const dispose = timelineCompactFeature.installAgent({ ctx, agent, config, logger })
  const timelineUpdate = (type = 'plugin:timeline/tree', eventSession = agent.session) => {
    ctx.emit('session/event', eventSession, { type, ignorable: true, seq: 10, time: Date.now(), data: {} })
  }
  const goIdle = () => {
    agent.status = 'idle'
    ctx.emit('agent/status', { agent, status: 'idle' })
  }
  const goRunning = () => {
    agent.status = 'running'
    ctx.emit('agent/status', { agent, status: 'running' })
  }
  return { ctx, agent, compaction, logger, config, dispose, timelineUpdate, goIdle, goRunning, releaseIdle }
}

test('timeline compact is registered as a feature with a validated default-off cooldown and trigger scope', () => {
  assert.deepEqual(features.map(feature => feature.id), ['hashline', 'timeline-compact'])
  assert.equal(timelineCompactFeature.settings.order, 20)
  assert.equal(timelineCompactFeature.defaultEnabled, true)
  assert.deepEqual(DEFAULT_CONFIG, { triggerOn: 'task-updates', cooldownSeconds: 0 })
  assert.doesNotThrow(() => validateTimelineCompactConfig(DEFAULT_CONFIG))
  assert.doesNotThrow(() => validateTimelineCompactConfig({ triggerOn: 'all-updates', cooldownSeconds: 86400 }))
  assert.throws(() => validateTimelineCompactConfig({ triggerOn: 'nope', cooldownSeconds: 0 }), /triggerOn/)
  assert.throws(() => validateTimelineCompactConfig({ triggerOn: 'task-updates', cooldownSeconds: -1 }), /cooldownSeconds/)
  assert.throws(() => validateTimelineCompactConfig({ triggerOn: 'task-updates', cooldownSeconds: 1.5 }), /cooldownSeconds/)
  assert.throws(() => validateTimelineCompactConfig({ triggerOn: 'task-updates', cooldownSeconds: 86401 }), /cooldownSeconds/)
  assert.deepEqual(TIMELINE_TRIGGER_MODES, ['task-updates', 'all-updates'])
})

test('timeline record classification covers task-tree records and excludes bookkeeping in both modes', () => {
  for (const type of TIMELINE_TASK_RECORD_TYPES) {
    assert.equal(isTimelineUpdateRecord(type, 'task-updates'), true, type)
    assert.equal(isTimelineUpdateRecord(type, 'all-updates'), true, type)
  }
  assert.equal(isTimelineUpdateRecord('plugin:timeline/report', 'task-updates'), false)
  assert.equal(isTimelineUpdateRecord('plugin:timeline/report', 'all-updates'), true)
  assert.equal(isTimelineUpdateRecord('plugin:timeline/annotation', 'all-updates'), true)
  assert.equal(isTimelineUpdateRecord('plugin:timeline/request', 'all-updates'), false)
  assert.equal(isTimelineUpdateRecord('plugin:timeline/failure', 'all-updates'), false)
  assert.equal(isTimelineUpdateRecord('user/message', 'all-updates'), false)
  assert.equal(isTimelineUpdateRecord(null, 'all-updates'), false)
  assert.equal(isTimelineUpdateRecord('plugin:timeline/tree', 'unknown'), false)
  assert.ok(TIMELINE_ALL_RECORD_TYPES.includes('plugin:timeline/priority'))
})

test('a Timeline update during a turn is compacted once only after the agent becomes idle', async () => {
  const h = setup()
  h.timelineUpdate()
  await settle()
  assert.equal(h.compaction.calls.length, 0, 'must not compact while the turn is running')

  // Repeated updates in the same turn coalesce into one pending compaction.
  h.timelineUpdate()
  h.timelineUpdate()
  await settle()
  assert.equal(h.compaction.calls.length, 0)

  h.goIdle()
  await settle()
  assert.equal(h.compaction.calls.length, 1)
  assert.equal(h.compaction.calls[0].agent, h.agent)
  assert.ok(h.compaction.calls[0].signal instanceof AbortSignal)
  assert.equal(h.compaction.calls[0].signal.aborted, false)
  assert.ok(h.logger.entries.some(([level, message]) => level === 'info' && message.includes('replaced 2 surface node(s)')))
  assert.equal(h.ctx.listenerCount('session/event'), 1)
  assert.equal(h.ctx.listenerCount('agent/status'), 1)
  h.dispose()
})

test('a later Timeline update triggers a fresh compaction, so the feature is repeatable', async () => {
  const h = setup()
  h.timelineUpdate()
  h.goIdle()
  await settle()
  assert.equal(h.compaction.calls.length, 1)

  h.goRunning()
  h.timelineUpdate('plugin:timeline/tree')
  await settle()
  assert.equal(h.compaction.calls.length, 1)
  h.goIdle()
  await settle()
  assert.equal(h.compaction.calls.length, 2)

  // An update observed while already idle compacts without waiting for a turn.
  h.timelineUpdate('plugin:timeline/tree')
  await settle()
  assert.equal(h.compaction.calls.length, 3)
  h.dispose()
})

test('only matching, ignorable Timeline records for this agent Session count as updates', async () => {
  const h = setup({ config: { triggerOn: 'task-updates' } })
  h.agent.status = 'idle'
  // Another Session's timeline update must not trigger this agent.
  h.timelineUpdate('plugin:timeline/tree', { id: 'some-other-session' })
  // Non-timeline plugin records and non-ignorable lookalikes are ignored.
  h.ctx.emit('session/event', h.agent.session, { type: 'plugin:timeline/tree', ignorable: false, seq: 1, data: {} })
  h.ctx.emit('session/event', h.agent.session, { type: 'plugin:other/tree', ignorable: true, seq: 2, data: {} })
  h.ctx.emit('session/event', h.agent.session, { type: 'plugin:timeline/request', ignorable: true, seq: 3, data: {} })
  h.ctx.emit('session/event', h.agent.session, { type: 'plugin:timeline/report', ignorable: true, seq: 4, data: {} })
  await settle()
  assert.equal(h.compaction.calls.length, 0)

  h.timelineUpdate('plugin:timeline/tree')
  await settle()
  assert.equal(h.compaction.calls.length, 1)
  h.dispose()
})

test('all-updates mode reacts to additional Timeline state changes but never to report bookkeeping', async () => {
  const h = setup({ config: { triggerOn: 'all-updates' } })
  h.agent.status = 'idle'
  h.timelineUpdate('plugin:timeline/report')
  await settle()
  assert.equal(h.compaction.calls.length, 1)
  h.timelineUpdate('plugin:timeline/request')
  h.timelineUpdate('plugin:timeline/failure')
  await settle()
  assert.equal(h.compaction.calls.length, 1)
  h.timelineUpdate('plugin:timeline/annotation')
  await settle()
  assert.equal(h.compaction.calls.length, 2)
  h.dispose()
})

test('null result and ordinary failures are logged without breaking later updates', async () => {
  let mode = 'null'
  const compaction = fakeCompaction(() => {
    if (mode === 'null') return Promise.resolve(null)
    if (mode === 'throw') return Promise.reject(new Error('summary exploded'))
    return Promise.resolve({ shadowedSeqs: [1], shadowedTokenCount: 5 })
  })
  const h = setup({ compaction })
  h.agent.status = 'idle'

  h.timelineUpdate()
  await settle()
  assert.equal(compaction.calls.length, 1)
  assert.ok(h.logger.entries.some(([level, message]) => level === 'info' && message.includes('no compactable history')))

  mode = 'throw'
  h.timelineUpdate()
  await settle()
  assert.equal(compaction.calls.length, 2)
  assert.ok(h.logger.entries.some(([level, message]) => level === 'warn' && message.includes('summary exploded')))

  mode = 'ok'
  h.timelineUpdate()
  await settle()
  assert.equal(compaction.calls.length, 3)
  h.dispose()
})

test('a busy compaction service keeps the request pending and retries after the other maintenance settles', async () => {
  let failures = 1
  const compaction = fakeCompaction((_agent, _signal, count) => {
    if (count <= failures) {
      const busy = new Error('manual compaction requires an idle agent')
      busy.name = 'ManualCompactionError'
      busy.code = 'busy'
      return Promise.reject(busy)
    }
    return Promise.resolve({ shadowedSeqs: [1], shadowedTokenCount: 9 })
  })
  const h = setup({ compaction, agent: { autoIdle: false, status: 'idle' } })
  h.timelineUpdate()
  await settle()
  assert.equal(compaction.calls.length, 1, 'must not spin while the other maintenance still owns the agent')
  h.releaseIdle()
  await settle()
  assert.equal(compaction.calls.length, 2)
  assert.ok(h.logger.entries.some(([level, message]) => level === 'info' && message.includes('shadowed')))
  h.dispose()
})

test('when the Agent has no compaction service the feature quietly skips; root compaction remains a fallback', async () => {
  const root = fakeCompaction()
  const h = setup({
    agentPresets: { serviceFor: () => undefined },
    rootCompaction: root,
    agent: { status: 'idle' },
  })
  h.timelineUpdate()
  await settle()
  assert.equal(root.calls.length, 1)

  const noServiceCtx = fakeHostCtx()
  const noServiceAgent = { session: {}, status: 'idle' }
  assert.equal(resolveCompactionService(noServiceCtx, noServiceAgent), undefined)
  const none = setup({ agentPresets: { serviceFor: () => undefined }, agent: { status: 'idle' } })
  none.timelineUpdate()
  await settle()
  assert.equal(none.compaction.calls.length, 0)
  assert.ok(none.logger.entries.some(([level, message]) => level === 'debug' && message.includes('no compaction service')))
  h.dispose()
  none.dispose()
})

test('cooldown defers a follow-up compaction until the configured interval elapses', async () => {
  const h = setup({ config: { cooldownSeconds: 1 }, agent: { status: 'idle' } })
  h.timelineUpdate()
  await settle()
  assert.equal(h.compaction.calls.length, 1)
  h.timelineUpdate()
  await settle()
  assert.equal(h.compaction.calls.length, 1, 'second compaction must wait out the cooldown')
  await new Promise(resolve => setTimeout(resolve, 1100))
  await settle()
  assert.equal(h.compaction.calls.length, 2)
  h.dispose()
})

test('cleanup removes listeners, clears a pending cooldown, and aborts an in-flight compaction', async () => {
  let capturedSignal
  let rejectCompact
  const compaction = fakeCompaction((_agent, signal) => {
    capturedSignal = signal
    return new Promise((_resolve, reject) => { rejectCompact = reject })
  })
  const h = setup({ compaction })
  h.goIdle()
  h.timelineUpdate()
  await settle()
  assert.equal(compaction.calls.length, 1)
  assert.equal(capturedSignal.aborted, false)
  h.dispose()
  assert.equal(capturedSignal.aborted, true)
  assert.equal(h.ctx.listenerCount('session/event'), 0)
  assert.equal(h.ctx.listenerCount('agent/status'), 0)
  rejectCompact(new Error('aborted'))
  await settle()
  // Disposed handlers ignore late events and late rejections.
  h.timelineUpdate()
  h.goIdle()
  await settle()
  assert.equal(compaction.calls.length, 1)
  h.dispose() // idempotent

  const finite = setup({ agent: { status: 'idle' } })
  finite.timelineUpdate()
  await settle()
  assert.equal(finite.compaction.calls.length, 1)
  finite.dispose()
})
