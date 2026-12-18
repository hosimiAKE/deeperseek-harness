/**
 * Deeperseek Harness — Host entry.
 *
 * A bundle of coding-oriented capabilities for DeepSeek Harness. This entry
 * stays feature-agnostic: features come from src/features/index.js and the
 * feature host owns their configuration, lifecycle, and per-Agent scopes.
 */

import { createFeatureHost } from './src/core/feature-host.js'
import { features } from './src/features/index.js'
import { installSettingsBridge } from './src/core/settings-bridge.js'

export const name = 'deeperseek-harness'

/**
 * Core needs tools + agents. Every feature contributes its additional Host
 * service dependencies here, so adding a feature also adds what it injects.
 */
export const inject = Object.freeze([...new Set([
  'tools',
  'agents',
  ...features.flatMap(feature => feature.services ?? []),
])])

/**
 * @param {object} ctx Cordis plugin context
 * @param {unknown} config loader row config
 */
export function apply(ctx, config) {
  const host = createFeatureHost(ctx, features, config)
  ctx.effect(() => host.start(), 'deeperseek-harness: lifecycle')
  // Optional: registers the settings page's RPC channel when a Web GUI exists.
  installSettingsBridge(ctx, host, features)
}
