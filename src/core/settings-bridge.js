/**
 * Host side of the "Enhancements" settings page.
 *
 * The browser reaches us through DSH's own Connection RPC channel instead of a
 * bespoke HTTP route: Connection enforces the same-origin/credential policy and
 * gives every call an admitted Peer. Only owner peers may read or save.
 *
 * Registration is optional: profiles without a Web GUI simply never activate
 * the child context, leaving every enhancement working as before.
 */

import { ConfigError, isPlainObject } from './config.js'
import {
  buildSettingsSnapshot,
  normalizeSettingsSubmission,
  SettingsConflictError,
  snapshotOfRawConfig,
} from './settings.js'

export const SETTINGS_CHANNEL = '/deeperseek-harness'
export const SETTINGS_GET = 'settings/get'
export const SETTINGS_SAVE = 'settings/save'

function success(value) {
  return { ok: true, value }
}

function failure(code, message) {
  return { ok: false, error: { code, message, details: {} } }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

function isOwner(peer) {
  return peer !== null && typeof peer === 'object' && peer.principal?.kind === 'owner'
}

function editorOf(ctx) {
  if (typeof ctx.get !== 'function') return undefined
  try {
    return ctx.get('configEditor')
  } catch {
    return undefined
  }
}

function writableNow(ctx) {
  const editor = editorOf(ctx)
  return editor !== undefined && editor !== null &&
    typeof editor.edit === 'function' &&
    ctx.fiber !== undefined && ctx.fiber !== null && ctx.fiber.entry !== undefined
}

function parseSavePayload(payload) {
  if (!isPlainObject(payload)) throw new ConfigError('settings payload must be an object')
  for (const key of Object.keys(payload)) {
    if (key !== 'revision' && key !== 'features') {
      throw new ConfigError(`unknown settings payload key "${key}"`)
    }
  }
  if (typeof payload.revision !== 'string' || payload.revision.length === 0) {
    throw new ConfigError('revision must be a non-empty string')
  }
  return payload
}

async function saveSettings(ctx, host, featureDefs, payload) {
  const request = parseSavePayload(payload)
  const submitted = normalizeSettingsSubmission(featureDefs, request.features)
  const editor = editorOf(ctx)
  const entry = ctx.fiber?.entry
  if (editor === undefined || editor === null || typeof editor.edit !== 'function' || entry === undefined) {
    return failure(
      'deeperseek/unavailable',
      'Settings cannot be saved in this profile: the config editor or this plugin row is unavailable.',
    )
  }

  try {
    await editor.edit(entry, (current) => {
      const snapshot = snapshotOfRawConfig(featureDefs, current)
      if (snapshot.revision !== request.revision) {
        throw new SettingsConflictError()
      }
      return submitted.raw
    })
  } catch (error) {
    if (error instanceof SettingsConflictError) {
      return failure('deeperseek/conflict', error.message)
    }
    if (error instanceof ConfigError) {
      return failure('deeperseek/invalid-settings', messageOf(error))
    }
    return failure('deeperseek/save-failed', `Could not save settings: ${messageOf(error)}`)
  }

  return success({ ...buildSettingsSnapshot(submitted.resolved), writable: true })
}

/**
 * Install the optional Connection RPC bridge for one FeatureHost.
 *
 * @param {object} ctx Host plugin context (the deeperseek-harness row).
 * @param {{ settingsSnapshot: () => object }} host Feature host.
 * @param {readonly object[]} featureDefs Feature definitions.
 * @returns {boolean} Whether optional registration was attempted.
 */
export function installSettingsBridge(ctx, host, featureDefs) {
  if (ctx === null || typeof ctx !== 'object' || typeof ctx.inject !== 'function') return false
  try {
    ctx.inject(['connection', 'webServer'], (scope) => {
      const connection = scope.connection ?? (typeof scope.get === 'function' ? scope.get('connection') : undefined)
      if (connection === undefined || connection === null ||
        connection.rpc === undefined || typeof connection.rpc.handle !== 'function') return

      connection.rpc.handle(SETTINGS_CHANNEL, async (endpoint, payload, signal, peer) => {
        if (!isOwner(peer)) {
          return failure('deeperseek/forbidden', 'Enhancement settings require owner access.')
        }
        try {
          if (signal?.aborted) return failure('deeperseek/cancelled', 'The request was cancelled.')
          if (endpoint === SETTINGS_GET) {
            return success({ ...host.settingsSnapshot(), writable: writableNow(ctx) })
          }
          if (endpoint === SETTINGS_SAVE) {
            return await saveSettings(ctx, host, featureDefs, payload)
          }
          return failure('deeperseek/not-found', `Unknown settings endpoint "${String(endpoint)}".`)
        } catch (error) {
          if (error instanceof ConfigError) {
            return failure('deeperseek/invalid-settings', messageOf(error))
          }
          return failure('deeperseek/internal', messageOf(error))
        }
      })
    })
  } catch (error) {
    try {
      const logger = ctx.logger
      if (logger !== undefined && typeof logger.warn === 'function') {
        logger.warn(`deeperseek-harness: settings bridge unavailable: ${messageOf(error)}`)
      }
    } catch {
      // An optional UI bridge must never prevent the enhancements from loading.
    }
    return false
  }
  return true
}
