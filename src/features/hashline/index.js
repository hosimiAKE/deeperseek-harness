/**
 * Hashline feature: replaces the per-Agent read/edit tools with hashline
 * anchored versions and hides the legacy apply_patch tool while active.
 */

import { createHashlineTools } from './tools.js'

export const DEFAULT_CONFIG = Object.freeze({
  readLimit: 2000,
  readMaxLineLength: 2000,
  readMaxBytes: 51200,
  maxEchoAnchors: 40,
  maxEdits: 100,
  editMaxFileBytes: 8 * 1024 * 1024,
  hideApplyPatch: true,
})

/**
 * @param {Record<string, unknown>} config
 */
export function validateHashlineConfig(config) {
  const integerMins = {
    readLimit: 1,
    readMaxLineLength: 1,
    readMaxBytes: 128,
    maxEchoAnchors: 0,
    maxEdits: 1,
    editMaxFileBytes: 128,
  }
  for (const [key, min] of Object.entries(integerMins)) {
    const value = config[key]
    if (!Number.isSafeInteger(value) || value < min) {
      throw new Error(`${key} must be an integer >= ${min}`)
    }
  }
  if (typeof config.hideApplyPatch !== 'boolean') {
    throw new Error('hideApplyPatch must be a boolean')
  }
}

function disposeReverse(disposers) {
  for (const dispose of disposers.splice(0).reverse()) {
    try {
      dispose()
    } catch {
      // Agent teardown and plugin teardown can race; each disposer is idempotent.
    }
  }
}

export const hashlineFeature = {
  id: 'hashline',
  title: 'Hashline editing',
  description: 'Content-hash line anchors for read and edit; hides the legacy apply_patch tool.',
  defaultConfig: DEFAULT_CONFIG,
  /** Additional Host services required by this feature (merged into the bundle inject list). */
  services: ['fs', 'workingDirectory'],
  validateConfig: validateHashlineConfig,
  settings: {
    order: 10,
    fields: [
      { key: 'readLimit', kind: 'integer', min: 1 },
      { key: 'readMaxLineLength', kind: 'integer', min: 1 },
      { key: 'readMaxBytes', kind: 'integer', min: 128 },
      { key: 'maxEchoAnchors', kind: 'integer', min: 0 },
      { key: 'maxEdits', kind: 'integer', min: 1 },
      { key: 'editMaxFileBytes', kind: 'integer', min: 128 },
      { key: 'hideApplyPatch', kind: 'boolean' },
    ],
  },

  /**
   * Install on one Agent's own scope, so read/edit shadow the inherited
   * built-ins and are removed with either the Agent or the plugin.
   * @param {{ agent: object, agentCtx: object, config: Record<string, any>, logger: object }} api
   */
  installAgent(api) {
    const { ctx, agent, agentCtx, config, logger } = api
    const teardown = agentCtx.effect(() => {
      const disposers = []
      const cleanup = () => disposeReverse(disposers)
      try {
        // Tool registrations belong to the Agent scope, but service access
        // (fs, workingDirectory, emit, waterfall) uses this plugin's injected
        // context. agentCtx has no injection list and cannot read those services.
        const tools = createHashlineTools(ctx, config, api.runtime)
        disposers.push(agentCtx.tools.register(tools.read))
        disposers.push(agentCtx.tools.register(tools.edit))
        if (config.hideApplyPatch) {
          disposers.push(agentCtx.tools.restrict({ deny: ['apply_patch'] }))
        }
        logger.debug(`installed read/edit for agent ${String(agent?.id ?? '<unknown>')}`)
        return cleanup
      } catch (error) {
        cleanup()
        throw error
      }
    }, 'deeperseek-harness: hashline')

    return () => {
      try {
        teardown()
      } catch {
        // The Agent scope may already be disposed.
      }
    }
  },
}

export default hashlineFeature
