/** Configuration validation for the feature host. Pure and DSH-independent. */

export class ConfigError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message)
    this.name = 'ConfigError'
    this.code = 'DSH_CODER_KIT_CONFIG'
  }
}

export function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Resolve every declared feature's defaults, enabled state, and feature-level
 * validation. Unknown feature ids and keys are errors so typos never silently
 * disable a coding aid.
 *
 * Top-level shape:
 *   { features: { <id>: { enabled?: boolean, ...featureConfig } } }
 *
 * @param {readonly object[]} featureDefs
 * @param {unknown} rawConfig
 * @returns {Array<{ definition: object, id: string, enabled: boolean, config: Record<string, unknown> }>}
 */
export function resolveFeatureConfigs(featureDefs, rawConfig) {
  if (!Array.isArray(featureDefs)) throw new ConfigError('feature definitions must be an array')
  const seen = new Set()
  for (const definition of featureDefs) {
    if (!definition || typeof definition !== 'object') throw new ConfigError('feature definition must be an object')
    if (typeof definition.id !== 'string' || definition.id.length === 0) {
      throw new ConfigError('every feature definition needs a non-empty string id')
    }
    if (seen.has(definition.id)) throw new ConfigError(`duplicate feature id "${definition.id}"`)
    seen.add(definition.id)
  }

  if (rawConfig === undefined || rawConfig === null) rawConfig = {}
  if (!isPlainObject(rawConfig)) throw new ConfigError('plugin config must be an object')

  for (const key of Object.keys(rawConfig)) {
    if (key !== 'features') {
      throw new ConfigError(`unknown config key "${key}"; the only top-level key is "features"`)
    }
  }

  const rawFeatures = rawConfig.features ?? {}
  if (!isPlainObject(rawFeatures)) throw new ConfigError('config.features must be an object keyed by feature id')
  for (const key of Object.keys(rawFeatures)) {
    if (!seen.has(key)) {
      throw new ConfigError(`unknown feature "${key}" in config.features; available features: ${[...seen].join(', ')}`)
    }
  }

  const resolved = []
  for (const definition of featureDefs) {
    const defaults = definition.defaultConfig ?? {}
    if (!isPlainObject(defaults)) throw new ConfigError(`features.${definition.id}: defaultConfig must be an object`)
    const entry = rawFeatures[definition.id] ?? {}
    if (!isPlainObject(entry)) throw new ConfigError(`config.features.${definition.id} must be an object`)

    const allowed = new Set(['enabled', ...Object.keys(defaults)])
    for (const key of Object.keys(entry)) {
      if (!allowed.has(key)) {
        throw new ConfigError(
          `unknown config key "features.${definition.id}.${key}"; allowed keys: ${[...allowed].join(', ')}`,
        )
      }
    }

    const enabled = entry.enabled ?? definition.defaultEnabled ?? true
    if (typeof enabled !== 'boolean') {
      throw new ConfigError(`features.${definition.id}.enabled must be a boolean`)
    }

    const config = {}
    for (const key of Object.keys(defaults)) config[key] = defaults[key]
    for (const key of Object.keys(entry)) {
      if (key !== 'enabled') config[key] = entry[key]
    }

    if (definition.validateConfig !== undefined) {
      if (typeof definition.validateConfig !== 'function') {
        throw new ConfigError(`features.${definition.id}: validateConfig must be a function`)
      }
      try {
        definition.validateConfig(config)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new ConfigError(`features.${definition.id}: ${message}`)
      }
    }

    resolved.push({ definition, id: definition.id, enabled, config: Object.freeze(config) })
  }
  return resolved
}
