import test from 'node:test'
import assert from 'node:assert/strict'

import { ConfigError, resolveFeatureConfigs } from '../src/core/config.js'
import { createFeatureHost } from '../src/core/feature-host.js'

function fakeCtx(initialAgents = []) {
  const listeners = new Map()
  const agents = [...initialAgents]
  const logs = []
  const ctx = {
    logger: {
      debug: message => logs.push(['debug', message]),
      info: message => logs.push(['info', message]),
      warn: message => logs.push(['warn', message]),
      error: message => logs.push(['error', message]),
    },
    logs,
    on(event, fn) {
      let set = listeners.get(event)
      if (set === undefined) {
        set = new Set()
        listeners.set(event, set)
      }
      set.add(fn)
      return () => set.delete(fn)
    },
    fire(event, payload) {
      for (const fn of [...(listeners.get(event) ?? [])]) fn(payload)
    },
    get(name) {
      if (name === 'agents') return { list: () => [...agents] }
      return undefined
    },
    addAgent(agent) {
      agents.push(agent)
      this.fire('agent/created', { agent })
    },
    disposeAgent(agent) {
      const index = agents.indexOf(agent)
      if (index >= 0) agents.splice(index, 1)
      this.fire('agent/disposed', { agent })
    },
    listenerCount(event) {
      return listeners.get(event)?.size ?? 0
    },
  }
  return ctx
}

function alphaFeature(overrides = {}) {
  return {
    id: 'alpha',
    defaultConfig: { greeting: 'hello', count: 2 },
    validateConfig(config) {
      if (!Number.isInteger(config.count) || config.count < 1) throw new Error('count must be a positive integer')
    },
    setup(api) {
      api.logger.info('setup')
      this.setupCalls.push(api.config)
      return () => this.cleanups.push('setup')
    },
    installAgent(api) {
      this.installs.push(api.agent.id)
      return () => this.cleanups.push(`agent:${api.agent.id}`)
    },
    setupCalls: [],
    installs: [],
    cleanups: [],
    ...overrides,
  }
}

test('resolveFeatureConfigs: defaults, enabled, overrides, and frozen resolved config', () => {
  const feature = alphaFeature()
  const resolved = resolveFeatureConfigs([feature], {})
  assert.equal(resolved.length, 1)
  assert.equal(resolved[0].enabled, true)
  assert.deepEqual(resolved[0].config, { greeting: 'hello', count: 2 })
  assert.ok(Object.isFrozen(resolved[0].config))

  const overridden = resolveFeatureConfigs([feature], {
    features: { alpha: { enabled: false, greeting: 'hi', count: 7 } },
  })
  assert.equal(overridden[0].enabled, false)
  assert.deepEqual(overridden[0].config, { greeting: 'hi', count: 7 })
  // A later resolution starts from fresh defaults, not the previous object.
  assert.deepEqual(resolveFeatureConfigs([feature], {})[0].config, { greeting: 'hello', count: 2 })
})

test('resolveFeatureConfigs: invalid ids, keys, types, and feature options are loud errors', () => {
  const feature = alphaFeature()
  assert.throws(() => resolveFeatureConfigs([feature], { something: true }), /unknown config key "something"/)
  assert.throws(() => resolveFeatureConfigs([feature], { features: [] }), /config.features must be an object/)
  assert.throws(() => resolveFeatureConfigs([feature], { features: { typo: {} } }), /unknown feature "typo".*alpha/)
  assert.throws(() => resolveFeatureConfigs([feature], { features: { alpha: { typo: 1 } } }), /unknown config key "features.alpha.typo"/)
  assert.throws(() => resolveFeatureConfigs([feature], { features: { alpha: { enabled: 'yes' } } }), /enabled must be a boolean/)
  assert.throws(() => resolveFeatureConfigs([feature], { features: { alpha: { count: 0 } } }), /features.alpha: count must be a positive integer/)
  assert.throws(() => resolveFeatureConfigs([feature, { ...alphaFeature(), id: 'alpha' }], {}), /duplicate feature id/)
  assert.throws(() => resolveFeatureConfigs([feature], 'not-an-object'), /plugin config must be an object/)
  assert.throws(() => resolveFeatureConfigs([{ id: 'bad', defaultConfig: [] }], {}), ConfigError)
})

test('feature host installs on existing and newly created agents, and releases on dispose/unload', () => {
  const existing = { id: 'agent-existing', ctx: {} }
  const ctx = fakeCtx([existing])
  const alpha = alphaFeature()
  const beta = { id: 'beta', installAgent() { throw new Error('disabled feature must not install') } }
  const host = createFeatureHost(ctx, [alpha, beta], { features: { beta: { enabled: false } } })
  const stop = host.start()

  assert.deepEqual(alpha.setupCalls, [{ greeting: 'hello', count: 2 }])
  assert.deepEqual(alpha.installs, ['agent-existing'])
  assert.deepEqual(host.installedFeatureIds(existing), ['alpha'])
  assert.equal(ctx.listenerCount('agent/created'), 1)
  assert.equal(ctx.listenerCount('agent/disposed'), 1)

  const fresh = { id: 'agent-new', ctx: {} }
  ctx.addAgent(fresh)
  assert.deepEqual(host.installedFeatureIds(fresh), ['alpha'])
  // Duplicate notifications for the same live Agent are ignored.
  ctx.fire('agent/created', { agent: fresh })
  assert.deepEqual(alpha.installs, ['agent-existing', 'agent-new'])

  ctx.disposeAgent(existing)
  assert.deepEqual(host.installedFeatureIds(existing), [])
  assert.deepEqual(alpha.cleanups, ['agent:agent-existing'])

  stop()
  stop()
  assert.deepEqual(host.installedFeatureIds(fresh), [])
  assert.ok(alpha.cleanups.includes('agent:agent-new'))
  assert.ok(alpha.cleanups.includes('setup'))
  assert.equal(ctx.listenerCount('agent/created'), 0)
  assert.equal(ctx.listenerCount('agent/disposed'), 0)

  ctx.addAgent({ id: 'after-stop', ctx: {} })
  assert.deepEqual(alpha.installs, ['agent-existing', 'agent-new'])
})

test('one feature failing installation does not block other features or agent creation', () => {
  const ctx = fakeCtx([])
  const broken = {
    id: 'broken',
    installAgent() { throw new Error('boom') },
  }
  const good = alphaFeature({ id: 'good' })
  const host = createFeatureHost(ctx, [broken, good], {})
  host.start()
  const agent = { id: 'a1', ctx: {} }
  assert.doesNotThrow(() => ctx.addAgent(agent))
  assert.deepEqual(host.installedFeatureIds(agent), ['good'])
  assert.ok(ctx.logs.some(([level, message]) => level === 'error' && message.includes('boom')))
  host.stop()
})

test('setup failure rolls back earlier setup and leaves no listeners behind', () => {
  const ctx = fakeCtx([])
  const alpha = alphaFeature()
  const broken = {
    id: 'broken',
    setup() { throw new Error('setup boom') },
  }
  const host = createFeatureHost(ctx, [alpha, broken], {})
  assert.throws(() => host.start(), /setup boom/)
  assert.deepEqual(alpha.cleanups, ['setup'])
  assert.equal(ctx.listenerCount('agent/created'), 0)
  assert.equal(ctx.listenerCount('agent/disposed'), 0)
})

test('a non-function installAgent return is reported but ignored', () => {
  const ctx = fakeCtx([])
  const bad = { id: 'bad', installAgent() { return 42 } }
  const host = createFeatureHost(ctx, [bad], {})
  host.start()
  ctx.addAgent({ id: 'a', ctx: {} })
  assert.ok(ctx.logs.some(([level, message]) => level === 'warn' && message.includes('cleanup function')))
  host.stop()
})
