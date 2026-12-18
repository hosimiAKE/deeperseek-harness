/**
 * Pure settings-document helpers shared by the Host RPC bridge and tests.
 * Nothing here knows about the Web UI or writes files.
 */

import { createHash } from 'node:crypto'
import { ConfigError, isPlainObject, resolveFeatureConfigs } from './config.js'

export const SETTINGS_VERSION = 1

/** Refusal to overwrite settings changed by another writer since the form was read. */
export class SettingsConflictError extends Error {
  constructor(message = 'settings changed since they were read; refresh and try again') {
    super(message)
    this.name = 'SettingsConflictError'
    this.code = 'DEEPERSEEK_SETTINGS_CONFLICT'
  }
}

function featureOrder(entry) {
  const order = entry.definition.settings?.order
  return typeof order === 'number' && Number.isFinite(order) ? order : 1000
}

/**
 * Stable content revision of the effective feature settings (not metadata).
 * The UI sends it back so a stale form cannot overwrite somebody else's save.
 *
 * @param {readonly { id: string, enabled: boolean, config: Record<string, unknown> }[]} resolved
 * @returns {string}
 */
export function settingsRevision(resolved) {
  const value = resolved.map(entry => [entry.id, entry.enabled, entry.config])
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24)
}

/**
 * Build the JSON-safe document consumed by the "Enhancements" settings page.
 *
 * @param {readonly { definition: object, id: string, enabled: boolean, config: Record<string, unknown> }[]} resolved
 * @returns {object}
 */
export function buildSettingsSnapshot(resolved) {
  const ordered = [...resolved].sort((a, b) => featureOrder(a) - featureOrder(b))
  const features = ordered.map(entry => {
    const fields = Array.isArray(entry.definition.settings?.fields) ? entry.definition.settings.fields : []
    return {
      id: entry.id,
      order: featureOrder(entry),
      enabled: entry.enabled,
      config: { ...entry.config },
      defaults: {
        enabled: entry.definition.defaultEnabled ?? true,
        config: { ...(entry.definition.defaultConfig ?? {}) },
      },
      fields: fields.map(field => ({
        ...field,
        ...(Array.isArray(field.options) ? { options: [...field.options] } : {}),
      })),
    }
  })
  return {
    version: SETTINGS_VERSION,
    revision: settingsRevision(ordered),
    features,
  }
}

/**
 * Validate a settings form submission and normalize it into the complete raw
 * plugin config to persist. Unknown ids/keys and invalid values fail with the
 * same ConfigError the loader would raise on plugin start.
 *
 * @param {readonly object[]} featureDefs
 * @param {unknown} features
 * @returns {{ raw: { features: Record<string, Record<string, unknown>> }, resolved: Array<object> }}
 */
export function normalizeSettingsSubmission(featureDefs, features) {
  if (!isPlainObject(features)) {
    throw new ConfigError('features must be an object keyed by feature id')
  }
  const resolved = resolveFeatureConfigs(featureDefs, { features })
  const normalized = {}
  for (const entry of resolved) {
    normalized[entry.id] = { enabled: entry.enabled, ...entry.config }
  }
  const canonical = resolveFeatureConfigs(featureDefs, { features: normalized })
  return { raw: { features: normalized }, resolved: canonical }
}

/**
 * Effective snapshot of a raw stored config, used to detect concurrent writes
 * inside configEditor.edit's serialized change callback.
 *
 * @param {readonly object[]} featureDefs
 * @param {unknown} rawConfig
 * @returns {object}
 */
export function snapshotOfRawConfig(featureDefs, rawConfig) {
  return buildSettingsSnapshot(resolveFeatureConfigs(featureDefs, rawConfig))
}
