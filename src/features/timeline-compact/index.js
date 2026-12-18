/**
 * Timeline-triggered compaction feature.
 *
 * Timeline stores its task tree and reports in the append-only Session log
 * (`plugin:timeline/*` records) and folds them through a Session projection.
 * After a qualifying Timeline update this feature asks the Agent's own
 * compaction service for one idle-session compaction.
 *
 * Safety rules that keep Timeline maintainable after a compaction:
 * - Never compact inside a running turn. Timeline snapshots its `timeline:state`
 *   system-prompt context once per turn, and during that turn relies on the
 *   latest timeline tool results for edits. Compaction instead waits until the
 *   Agent is idle (normally the end of the turn), so the next turn rebuilds that
 *   snapshot from the intact Timeline projection.
 * - Use the official `compaction.compactNow()` maintenance path: it replaces
 *   only model-visible surface history, protected by DSH's balanced-range and
 *   concurrency checks. Session log records and projections are preserved, so
 *   Timeline keeps working and later updates can trigger compaction again.
 * - Coalesce every update observed while running into one pending attempt and
 *   never run two attempts concurrently for one Agent.
 *
 * @module deeperseek-harness/src/features/timeline-compact
 */

import { isTimelineUpdateRecord, TIMELINE_TRIGGER_MODES } from './triggers.js'

export const id = 'timeline-compact'

export const DEFAULT_CONFIG = Object.freeze({
  triggerOn: 'task-updates',
  cooldownSeconds: 0,
})

/**
 * @param {Record<string, unknown>} config
 */
export function validateTimelineCompactConfig(config) {
  if (!TIMELINE_TRIGGER_MODES.includes(config.triggerOn)) {
    throw new Error(`triggerOn must be one of: ${TIMELINE_TRIGGER_MODES.join(', ')}`)
  }
  if (!Number.isSafeInteger(config.cooldownSeconds) || config.cooldownSeconds < 0 || config.cooldownSeconds > 86_400) {
    throw new Error('cooldownSeconds must be an integer between 0 and 86400')
  }
}

/**
 * Resolve the compaction implementation that belongs to this exact Agent.
 * Desktop profiles compose compaction inside each preset's isolated scope, so
 * the root plugin context cannot read it directly. `agentPresets.serviceFor`
 * is the supported lookup for a preset-owned service. A host-level
 * `ctx.compaction` remains a fallback for simpler compositions.
 *
 * @param {object} ctx Plugin context.
 * @param {object} agent Live Agent.
 * @returns {object | undefined}
 */
export function resolveCompactionService(ctx, agent) {
  try {
    const presets = typeof ctx.get === 'function' ? ctx.get('agentPresets') : undefined
    if (presets !== undefined && typeof presets.serviceFor === 'function') {
      const service = presets.serviceFor(agent, 'compaction')
      if (service !== undefined && service !== null) return service
    }
  } catch {
    // Optional lookup: an older or non-preset composition may not offer it.
  }
  try {
    const service = typeof ctx.get === 'function' ? ctx.get('compaction') : undefined
    return service ?? undefined
  } catch {
    return undefined
  }
}

function isBusyError(error) {
  return error !== null && typeof error === 'object' &&
    (error.code === 'busy')
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function describeResult(result) {
  if (result === null || result === undefined) return 'no compactable history'
  const count = Array.isArray(result.shadowedSeqs) ? result.shadowedSeqs.length : 0
  const tokens = Number.isFinite(result.shadowedTokenCount) ? result.shadowedTokenCount : 0
  return `replaced ${count} surface node(s), ~${tokens} tokens shadowed`
}

/**
 * Install the scheduler for one live Agent.
 *
 * @param {{
 *   ctx: object,
 *   agent: object,
 *   config: Readonly<Record<string, any>>,
 *   logger?: { debug?: Function, info?: Function, warn?: Function, error?: Function },
 * }} api
 * @returns {() => void} Cleanup function; safe to call more than once.
 */
export function installTimelineCompaction(api) {
  const { ctx, agent, config } = api
  const logger = api.logger ?? {}
  const session = agent?.session
  if (session === undefined || typeof ctx?.on !== 'function') {
    return () => {}
  }

  const controller = new AbortController()
  let disposed = false
  let pending = false
  let scheduled = false
  let running = false
  let lastAttemptAt = null
  let timer = null
  let waitingForIdle = false
  let busyRetries = 0

  const log = (level, message) => {
    try {
      const fn = logger[level]
      if (typeof fn === 'function') fn.call(logger, message)
    } catch {
      // Logging must never change compaction behavior.
    }
  }

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const armCooldown = milliseconds => {
    clearTimer()
    timer = setTimeout(() => {
      timer = null
      schedule()
    }, Math.max(1, milliseconds))
    if (timer !== null && typeof timer.unref === 'function') timer.unref()
  }

  function schedule() {
    if (disposed || scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      void attempt()
    })
  }

  async function attempt() {
    if (disposed || running || !pending) return
    // A running turn keeps Timeline's turn-scoped prompt snapshot and tool
    // results coherent. Pending work waits for the idle transition.
    if (agent.status !== 'idle') return

    const cooldownMs = config.cooldownSeconds * 1000
    if (cooldownMs > 0 && lastAttemptAt !== null) {
      const remaining = cooldownMs - (Date.now() - lastAttemptAt)
      if (remaining > 0) {
        armCooldown(remaining)
        return
      }
    }

    const compaction = resolveCompactionService(ctx, agent)
    if (compaction === undefined || typeof compaction.compactNow !== 'function') {
      pending = false
      log('debug', 'timeline update observed, but this Agent has no compaction service; skipping')
      return
    }

    pending = false
    running = true
    lastAttemptAt = Date.now()
    try {
      const result = await compaction.compactNow(agent, controller.signal)
      if (!disposed) {
        busyRetries = 0
        log('info', `timeline-triggered compaction: ${describeResult(result)}`)
      }
    } catch (error) {
      if (disposed || controller.signal.aborted) return
      if (isBusyError(error)) {
        // Another maintenance task owns the Agent. Keep the request pending and
        // retry after it settles, with a small bound so a persistent lock cannot
        // spin forever. A later Timeline update or idle event also retries.
        pending = true
        if (busyRetries < 3) {
          busyRetries += 1
          if (!waitingForIdle && typeof agent.whenIdle === 'function') {
            waitingForIdle = true
            Promise.resolve(agent.whenIdle()).then(() => {
              waitingForIdle = false
              if (!disposed && pending) schedule()
            }, () => {
              waitingForIdle = false
            })
          }
        } else {
          log('warn', 'timeline-triggered compaction is still busy; leaving it pending until the next update or idle event')
        }
      } else {
        log('warn', `timeline-triggered compaction failed: ${messageOf(error)}`)
      }
    } finally {
      running = false
      // Updates that arrived while compacting stay coalesced into a new attempt.
      if (pending && !disposed && !waitingForIdle && agent.status === 'idle') schedule()
    }
  }

  const offSession = ctx.on('session/event', (eventSession, event) => {
    if (disposed || eventSession !== session) return
    if (event === null || typeof event !== 'object' || event.ignorable !== true) return
    if (!isTimelineUpdateRecord(event.type, config.triggerOn)) return
    pending = true
    busyRetries = 0
    // An update while idle runs soon; an update during a turn waits for idle.
    if (agent.status === 'idle') schedule()
  }, { global: true })

  const offStatus = ctx.on('agent/status', (payload) => {
    if (disposed || payload === null || typeof payload !== 'object') return
    if (payload.agent !== agent || payload.status !== 'idle') return
    if (pending) schedule()
  }, { global: true })

  const dispose = () => {
    if (disposed) return
    disposed = true
    clearTimer()
    try {
      if (typeof offSession === 'function') offSession()
    } catch {
      // The plugin context may already have removed the listener.
    }
    try {
      if (typeof offStatus === 'function') offStatus()
    } catch {
      // Same as above.
    }
    if (!controller.signal.aborted) controller.abort()
  }

  return dispose
}

export const timelineCompactFeature = {
  id,
  title: 'Timeline-triggered compaction',
  description: 'After a Timeline update, compact the Agent context once it is safely idle.',
  defaultConfig: DEFAULT_CONFIG,
  defaultEnabled: true,
  settings: {
    order: 20,
    fields: [
      { key: 'triggerOn', kind: 'enum', options: [...TIMELINE_TRIGGER_MODES] },
      { key: 'cooldownSeconds', kind: 'integer', min: 0, max: 86_400 },
    ],
  },
  validateConfig: validateTimelineCompactConfig,
  installAgent(api) {
    const { ctx, agent, config, logger } = api
    const dispose = installTimelineCompaction({ ctx, agent, config, logger })
    return dispose
  },
}

export default timelineCompactFeature
