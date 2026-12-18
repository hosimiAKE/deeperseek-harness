/**
 * Feature host: validates feature configuration, owns the plugin lifecycle,
 * and installs every enabled feature into each Agent's own scope. Core never
 * contains feature-specific branches; adding a capability means adding a
 * Feature definition and listing it in src/features/index.js.
 */

import { resolveFeatureConfigs } from './config.js'
import { buildSettingsSnapshot } from './settings.js'

function errorSummary(error) {
  return error instanceof Error ? error.message : String(error)
}

function createLogger(base, prefix) {
  const write = (level, message) => {
    const text = `[${prefix}] ${message}`
    try {
      const fn = base && typeof base[level] === 'function' ? base[level] : undefined
      if (fn !== undefined) {
        fn.call(base, text)
        return
      }
    } catch {
      // Logging must never affect plugin behavior.
    }
    if (level === 'error' || level === 'warn') {
      const fallback = level === 'error' ? console.error : console.warn
      fallback(text)
    }
  }
  return {
    debug: message => write('debug', message),
    info: message => write('info', message),
    warn: message => write('warn', message),
    error: message => write('error', message),
  }
}

/**
 * Create a feature host bound to one DSH plugin context.
 *
 * @param {object} ctx Cordis plugin context (tools/agents are core dependencies;
 *   enabled features may add service dependencies through their `services` list)
 * @param {readonly object[]} featureDefs
 * @param {unknown} rawConfig
 * @param {{ logger?: object }} [options] internal test seam
 */
export function createFeatureHost(ctx, featureDefs, rawConfig, options = {}) {
  const resolved = resolveFeatureConfigs(featureDefs, rawConfig)
  const enabled = resolved.filter(entry => entry.enabled)
  /** @type {Map<object, Array<{ featureId: string, teardown: () => void }>>} */
  const agentStates = new Map()
  /** @type {Array<{ featureId: string, cleanup: () => void }>} */
  const setupCleanups = []
  /** @type {Array<() => void>} */
  const listenerCleanups = []
  let started = false
  let stopped = false

  const baseLogger = options.logger ?? (ctx.logger && typeof ctx.logger === 'object' ? ctx.logger : undefined)

  function apiFor(entry, extras = {}) {
    return {
      ctx,
      featureId: entry.id,
      definition: entry.definition,
      config: entry.config,
      logger: createLogger(baseLogger, `deeperseek-harness:${entry.id}`),
      ...extras,
    }
  }

  function releaseAgent(agent) {
    const state = agentStates.get(agent)
    if (state === undefined) return
    agentStates.delete(agent)
    for (const installed of [...state].reverse()) {
      try {
        installed.teardown()
      } catch (error) {
        const logger = createLogger(baseLogger, `deeperseek-harness:${installed.featureId}`)
        logger.warn(`cleanup for agent ${String(agent?.id ?? '<unknown>')} failed: ${errorSummary(error)}`)
      }
    }
  }

  function installAgent(agent) {
    if (stopped || agent === null || typeof agent !== 'object' || agent.ctx === undefined) return
    if (agentStates.has(agent)) return
    /** @type {Array<{ featureId: string, teardown: () => void }>} */
    const installed = []
    agentStates.set(agent, installed)

    for (const entry of enabled) {
      if (typeof entry.definition.installAgent !== 'function') continue
      const logger = createLogger(baseLogger, `deeperseek-harness:${entry.id}`)
      try {
        const teardown = entry.definition.installAgent(apiFor(entry, { agent, agentCtx: agent.ctx }))
        if (typeof teardown === 'function') {
          installed.push({ featureId: entry.id, teardown })
        } else if (teardown !== undefined) {
          logger.warn('installAgent() must return a cleanup function or undefined; ignored the returned value')
        }
      } catch (error) {
        // A coding enhancement must never prevent an Agent from being created.
        logger.error(`could not install for agent ${String(agent?.id ?? '<unknown>')}: ${errorSummary(error)}`)
      }
    }
  }

  function stop() {
    if (stopped) return
    stopped = true
    for (const off of listenerCleanups.splice(0).reverse()) {
      try {
        off()
      } catch {
        // The owning context may already have removed the listener.
      }
    }
    for (const agent of [...agentStates.keys()]) releaseAgent(agent)
    for (const setup of setupCleanups.splice(0).reverse()) {
      try {
        setup.cleanup()
      } catch (error) {
        createLogger(baseLogger, `deeperseek-harness:${setup.featureId}`).warn(`feature cleanup failed: ${errorSummary(error)}`)
      }
    }
    started = false
  }

  function start() {
    if (started) return stop
    started = true
    try {
      for (const entry of enabled) {
        if (typeof entry.definition.setup !== 'function') continue
        const cleanup = entry.definition.setup(apiFor(entry))
        if (typeof cleanup === 'function') {
          setupCleanups.push({ featureId: entry.id, cleanup })
        } else if (cleanup !== undefined) {
          throw new TypeError(`features.${entry.id}: setup() must return a cleanup function or undefined`)
        }
      }

      const offCreated = ctx.on('agent/created', (payload) => {
        const agent = payload && typeof payload === 'object' && 'agent' in payload ? payload.agent : payload
        installAgent(agent)
      })
      if (typeof offCreated === 'function') listenerCleanups.push(offCreated)
      const offDisposed = ctx.on('agent/disposed', (payload) => {
        const agent = payload && typeof payload === 'object' && 'agent' in payload ? payload.agent : payload
        releaseAgent(agent)
      })
      if (typeof offDisposed === 'function') listenerCleanups.push(offDisposed)

      const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
      if (agents && typeof agents.list === 'function') {
        for (const agent of agents.list()) installAgent(agent)
      }
    } catch (error) {
      stop()
      throw error
    }
    return stop
  }

  return {
    start,
    stop,
    installAgent,
    releaseAgent,
    /** @internal used by tests and diagnostics */
    installedFeatureIds(agent) {
      return (agentStates.get(agent) ?? []).map(item => item.featureId)
    },
    /** @internal */
    resolvedConfig(featureId) {
      return resolved.find(entry => entry.id === featureId)?.config
    },
    /** JSON-safe effective settings document for the “Enhancements” page. */
    settingsSnapshot() {
      return buildSettingsSnapshot(resolved)
    },
  }
}
