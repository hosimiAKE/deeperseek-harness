/**
 * Feature template. Copy this file to src/features/<your-id>/index.js,
 * rename the feature id and title, then add its definition to the array in
 * src/features/index.js. The core host does the rest: defaults + validation,
 * required Host services, existing Agents, new Agents, and teardown.
 */

export const exampleFeature = {
  id: 'example-feature',
  title: 'Example feature',
  description: 'Describe the concrete coding capability here.',

  /** Optional defaults. Every key (plus `enabled`) is accepted in config.features.<id>. */
  defaultConfig: {
    greeting: 'hello',
  },

  /** Extra Host services merged into the bundle's `inject` list. */
  // services: ['commands', 'settings'],

  /** Optional config guard, called after defaults are merged. Throw Error with a clear message. */
  validateConfig(config) {
    if (typeof config.greeting !== 'string' || config.greeting === '') {
      throw new Error('greeting must be a non-empty string')
    }
  },

  /** Optional plugin-wide setup. Return a cleanup function, or omit this hook. */
  setup(api) {
    api.logger.debug('example-feature setup')
    // const dispose = api.ctx.someRegistry.register(...)
    return () => {
      // dispose()
    }
  },

  /**
   * Optional per-Agent installation. Called for every live Agent and for each
   * future agent/created event. Register Agent-local tools/resources inside
   * agentCtx.effect so Agent disposal and plugin unload both tear them down.
   */
  installAgent(api) {
    const { ctx, agentCtx, config, logger } = api
    // Bind tools to `ctx` (the plugin context with injected services) and
    // register them in `agentCtx` (the Agent's own tool scope).
    return agentCtx.effect(() => {
      const disposers = []
      const cleanup = () => {
        for (const dispose of disposers.splice(0).reverse()) {
          try {
            dispose()
          } catch {
            // Teardown may race with Agent scope disposal.
          }
        }
      }
      try {
        // Example (create the definition in your own module):
        // const tool = createExampleTool(ctx, config)
        // disposers.push(agentCtx.tools.register(tool))
        logger.debug(`example-feature installed (${config.greeting})`)
        return cleanup
      } catch (error) {
        cleanup()
        throw error
      }
    }, 'deeperseek-harness: example-feature')
  },
}

export default exampleFeature
