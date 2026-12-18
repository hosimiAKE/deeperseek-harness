import test from 'node:test'
import assert from 'node:assert/strict'

import { createFeatureHost } from '../src/core/feature-host.js'
import { ConfigError, resolveFeatureConfigs } from '../src/core/config.js'
import {
  buildSettingsSnapshot,
  normalizeSettingsSubmission,
  SettingsConflictError,
  settingsRevision,
  snapshotOfRawConfig,
} from '../src/core/settings.js'
import {
  installSettingsBridge,
  SETTINGS_CHANNEL,
  SETTINGS_GET,
  SETTINGS_SAVE,
} from '../src/core/settings-bridge.js'
import { features } from '../src/features/index.js'

const OWNER = Object.freeze({ principal: Object.freeze({ kind: 'owner' }) })
const GUEST = Object.freeze({ principal: Object.freeze({ kind: 'device' }) })
const SIGNAL = new AbortController().signal

function makeRaw() {
  return { features: { hashline: { enabled: true }, 'timeline-compact': { enabled: true } } }
}

function createHarness(options = {}) {
  let currentRaw = JSON.parse(JSON.stringify(options.initialRaw ?? makeRaw()))
  const state = {
    edits: 0,
    writes: [],
    warnings: [],
    channel: undefined,
    handler: undefined,
    injectNames: undefined,
    editorError: options.editorError,
  }
  const editor = {
    async edit(entry, change) {
      state.edits++
      if (state.editorError !== undefined) throw state.editorError
      const result = change(JSON.parse(JSON.stringify(currentRaw)))
      state.writes.push(result)
      currentRaw = result
    },
  }
  const connection = {
    rpc: {
      handle(channel, handler) {
        if (options.handleError !== undefined) throw options.handleError
        state.channel = channel
        state.handler = handler
        return () => Promise.resolve()
      },
    },
  }
  const scope = { connection, get: name => name === 'connection' ? connection : undefined }
  const ctx = {
    fiber: options.entryPresent === false ? {} : { entry: { id: 'include:deeperseek-harness' } },
    logger: { warn: message => state.warnings.push(message) },
    get(name) {
      if (name === 'configEditor') return options.editorPresent === false ? undefined : editor
      return undefined
    },
    inject(names, callback) {
      state.injectNames = [...names]
      callback(scope)
      return () => {}
    },
  }
  const host = { settingsSnapshot: () => buildSettingsSnapshot(resolveFeatureConfigs(features, currentRaw)) }
  const installed = installSettingsBridge(ctx, host, features)
  return {
    state,
    get raw() { return currentRaw },
    setRaw(raw) { currentRaw = raw },
    installed,
    handler: state.handler,
    async invoke(endpoint, payload = null, peer = OWNER) {
      assert.equal(typeof state.handler, 'function')
      return state.handler(endpoint, payload, options.signal ?? SIGNAL, peer)
    },
  }
}

test('settings snapshot lists every feature in order with defaults, fields, and a content revision', () => {
  const resolved = resolveFeatureConfigs(features, {})
  const snapshot = buildSettingsSnapshot(resolved)
  assert.equal(snapshot.version, 1)
  assert.deepEqual(snapshot.features.map(f => f.id), ['hashline', 'timeline-compact'])
  assert.deepEqual(snapshot.features.map(f => f.order), [10, 20])
  assert.equal(typeof snapshot.revision, 'string')
  assert.equal(snapshot.revision, settingsRevision(resolved))
  assert.equal(snapshot.revision, buildSettingsSnapshot(resolved).revision)
  assert.equal(snapshot.revision, snapshotOfRawConfig(features, {}).revision)

  const hashline = snapshot.features[0]
  assert.equal(hashline.enabled, true)
  assert.equal(hashline.config.readLimit, 2000)
  assert.equal(hashline.defaults.enabled, true)
  assert.equal(hashline.defaults.config.editMaxFileBytes, 8 * 1024 * 1024)
  assert.deepEqual(hashline.fields.map(f => f.key), [
    'readLimit', 'readMaxLineLength', 'readMaxBytes', 'maxEchoAnchors', 'maxEdits', 'editMaxFileBytes', 'hideApplyPatch',
  ])
  for (const field of hashline.fields) {
    assert.ok(Object.hasOwn(hashline.defaults.config, field.key), `field ${field.key} must map to a real config key`)
    assert.ok(['integer', 'boolean', 'enum'].includes(field.kind))
  }

  const compact = snapshot.features[1]
  assert.equal(compact.enabled, true)
  assert.deepEqual(compact.config, { triggerOn: 'task-updates', cooldownSeconds: 0 })
  assert.deepEqual(compact.fields.map(f => f.key), ['triggerOn', 'cooldownSeconds'])
  assert.deepEqual(compact.fields[0].options, ['task-updates', 'all-updates'])
  assert.equal(compact.fields[1].min, 0)
  assert.equal(compact.fields[1].max, 86400)

  // Snapshot copies are detached from the resolved entries.
  snapshot.features[0].config.readLimit = 1
  snapshot.features[0].fields[0].min = 99
  assert.equal(resolved[0].config.readLimit, 2000)
  assert.equal(buildSettingsSnapshot(resolved).features[0].fields[0].min, 1)
})

test('revision ignores metadata/defaults and changes when any effective setting changes', () => {
  const base = buildSettingsSnapshot(resolveFeatureConfigs(features, {}))
  const same = buildSettingsSnapshot(resolveFeatureConfigs(features, {
    features: { hashline: { enabled: true, readLimit: 2000 }, 'timeline-compact': { enabled: true, triggerOn: 'task-updates', cooldownSeconds: 0 } },
  }))
  assert.equal(same.revision, base.revision)

  const disabled = buildSettingsSnapshot(resolveFeatureConfigs(features, { features: { hashline: { enabled: false } } }))
  assert.notEqual(disabled.revision, base.revision)
  const changed = buildSettingsSnapshot(resolveFeatureConfigs(features, { features: { hashline: { readLimit: 10 } } }))
  assert.notEqual(changed.revision, base.revision)
  const trigger = buildSettingsSnapshot(resolveFeatureConfigs(features, { features: { 'timeline-compact': { triggerOn: 'all-updates' } } }))
  assert.notEqual(trigger.revision, base.revision)
})

test('normalizeSettingsSubmission validates through the feature validators and fills defaults', () => {
  const result = normalizeSettingsSubmission(features, {
    hashline: { enabled: false, readLimit: 10, hideApplyPatch: false },
    'timeline-compact': { enabled: true, triggerOn: 'all-updates', cooldownSeconds: 60 },
  })
  assert.deepEqual(result.raw, {
    features: {
      hashline: {
        enabled: false,
        readLimit: 10,
        readMaxLineLength: 2000,
        readMaxBytes: 51200,
        maxEchoAnchors: 40,
        maxEdits: 100,
        editMaxFileBytes: 8388608,
        hideApplyPatch: false,
      },
      'timeline-compact': { enabled: true, triggerOn: 'all-updates', cooldownSeconds: 60 },
    },
  })
  // Normalized values are the same as a second validation pass.
  assert.deepEqual(result.resolved, resolveFeatureConfigs(features, result.raw))
  assert.equal(result.resolved[0].config.readLimit, 10)

  assert.throws(() => normalizeSettingsSubmission(features, []), ConfigError)
  assert.throws(() => normalizeSettingsSubmission(features, { unknown: {} }), /unknown feature "unknown"/)
  assert.throws(() => normalizeSettingsSubmission(features, { hashline: { typo: 1 } }), /unknown config key/)
  assert.throws(() => normalizeSettingsSubmission(features, { hashline: { readLimit: 0 } }), /readLimit must be an integer >= 1/)
  assert.throws(() => normalizeSettingsSubmission(features, { hashline: { hideApplyPatch: 'yes' } }), /hideApplyPatch must be a boolean/)
  assert.throws(() => normalizeSettingsSubmission(features, { 'timeline-compact': { triggerOn: 'sometimes' } }), /triggerOn/)
  assert.throws(() => normalizeSettingsSubmission(features, { 'timeline-compact': { cooldownSeconds: -1 } }), /cooldownSeconds/)
  assert.throws(() => normalizeSettingsSubmission(features, { hashline: { enabled: 1 } }), /enabled must be a boolean/)
})

test('FeatureHost exposes a JSON-safe settings snapshot including newly registered features', () => {
  const host = createFeatureHost({}, features, {})
  const snapshot = host.settingsSnapshot()
  assert.deepEqual(snapshot.features.map(f => f.id), ['hashline', 'timeline-compact'])
  assert.equal(JSON.parse(JSON.stringify(snapshot)).revision, snapshot.revision)
  assert.equal(snapshot.features[1].defaults.config.triggerOn, 'task-updates')
})

test('settings bridge registers the Connection RPC channel and serves GET/SAVE only to owner peers', async () => {
  const harness = createHarness()
  assert.equal(harness.installed, true)
  assert.equal(harness.state.channel, SETTINGS_CHANNEL)
  assert.deepEqual(harness.state.injectNames, ['connection', 'webServer'])
  assert.equal(typeof harness.handler, 'function')

  const got = await harness.invoke(SETTINGS_GET)
  assert.equal(got.ok, true)
  assert.equal(got.value.writable, true)
  assert.equal(got.value.features.length, 2)
  assert.deepEqual(got.value.features.map(f => f.id), ['hashline', 'timeline-compact'])

  const forbiddenGet = await harness.invoke(SETTINGS_GET, null, GUEST)
  assert.equal(forbiddenGet.ok, false)
  assert.equal(forbiddenGet.error.code, 'deeperseek/forbidden')
  const forbiddenSave = await harness.invoke(SETTINGS_SAVE, {}, GUEST)
  assert.equal(forbiddenSave.ok, false)
  assert.equal(forbiddenSave.error.code, 'deeperseek/forbidden')
  assert.equal(harness.state.edits, 0)

  const unknown = await harness.invoke('settings/nope')
  assert.equal(unknown.ok, false)
  assert.equal(unknown.error.code, 'deeperseek/not-found')
})

test('settings bridge validates a save, returns the new snapshot, and persists the complete config', async () => {
  const harness = createHarness()
  const before = await harness.invoke(SETTINGS_GET)
  const featuresDraft = {
    hashline: { enabled: true, ...before.value.features[0].config, readLimit: 321, hideApplyPatch: false },
    'timeline-compact': { enabled: false, triggerOn: 'all-updates', cooldownSeconds: 5 },
  }
  const saved = await harness.invoke(SETTINGS_SAVE, { revision: before.value.revision, features: featuresDraft })
  assert.equal(saved.ok, true)
  assert.equal(saved.value.writable, true)
  assert.equal(saved.value.features[0].config.readLimit, 321)
  assert.equal(saved.value.features[0].config.hideApplyPatch, false)
  assert.equal(saved.value.features[1].enabled, false)
  assert.equal(saved.value.features[1].config.triggerOn, 'all-updates')
  assert.equal(saved.value.features[1].config.cooldownSeconds, 5)
  assert.notEqual(saved.value.revision, before.value.revision)
  assert.equal(harness.state.edits, 1)
  assert.deepEqual(harness.raw, {
    features: {
      hashline: { enabled: true, ...featuresDraft.hashline },
      'timeline-compact': { enabled: false, ...featuresDraft['timeline-compact'] },
    },
  })
  assert.equal(saved.value.revision, snapshotOfRawConfig(features, harness.raw).revision)

  // The next GET sees the persisted effective values and a fresh writable status.
  const after = await harness.invoke(SETTINGS_GET)
  assert.equal(after.ok, true)
  assert.equal(after.value.revision, saved.value.revision)
  assert.equal(after.value.features[0].config.readLimit, 321)
})

test('settings bridge rejects malformed payloads and validator failures without calling the editor', async () => {
  const harness = createHarness()
  const baseline = await harness.invoke(SETTINGS_GET)
  const featuresDraft = {
    hashline: { enabled: true, ...baseline.value.features[0].config },
    'timeline-compact': { enabled: true, ...baseline.value.features[1].config },
  }
  const badPayloads = [
    null,
    {},
    { features: featuresDraft },
    { revision: '', features: featuresDraft },
    { revision: 42, features: featuresDraft },
    { revision: baseline.value.revision, features: featuresDraft, extra: true },
    { revision: baseline.value.revision, features: null },
    { revision: baseline.value.revision, features: { unknown: { enabled: true } } },
    { revision: baseline.value.revision, features: { ...featuresDraft, hashline: { ...featuresDraft.hashline, readLimit: 0 } } },
    { revision: baseline.value.revision, features: { ...featuresDraft, 'timeline-compact': { ...featuresDraft['timeline-compact'], triggerOn: 'nope' } } },
  ]
  for (const payload of badPayloads) {
    const response = await harness.invoke(SETTINGS_SAVE, payload)
    assert.equal(response.ok, false, JSON.stringify(payload))
    assert.equal(response.error.code, 'deeperseek/invalid-settings', JSON.stringify(payload))
    assert.equal(typeof response.error.message, 'string')
  }
  assert.equal(harness.state.edits, 0)
  assert.deepEqual(harness.raw, makeRaw())
})

test('settings bridge rejects a stale form revision instead of overwriting a concurrent change', async () => {
  const harness = createHarness()
  const before = await harness.invoke(SETTINGS_GET)
  const featuresDraft = {
    hashline: { enabled: true, ...before.value.features[0].config, readLimit: 100 },
    'timeline-compact': { enabled: true, ...before.value.features[1].config },
  }

  // Another writer changes the plugin config after this page was opened.
  harness.setRaw({ features: { hashline: { enabled: true, readLimit: 55 } } })
  const stale = await harness.invoke(SETTINGS_SAVE, { revision: before.value.revision, features: featuresDraft })
  assert.equal(stale.ok, false)
  assert.equal(stale.error.code, 'deeperseek/conflict')
  assert.match(stale.error.message, /changed since they were read/)
  assert.equal(harness.state.writes.length, 0)
  assert.equal(harness.raw.features.hashline.readLimit, 55)

  // After re-reading, the same save succeeds.
  const fresh = await harness.invoke(SETTINGS_GET)
  const saved = await harness.invoke(SETTINGS_SAVE, { revision: fresh.value.revision, features: featuresDraft })
  assert.equal(saved.ok, true)
  assert.equal(harness.raw.features.hashline.readLimit, 100)
})

test('settings bridge reports read-only and failed saves explicitly', async () => {
  const readOnly = createHarness({ editorPresent: false })
  const got = await readOnly.invoke(SETTINGS_GET)
  assert.equal(got.ok, true)
  assert.equal(got.value.writable, false)
  const noEditor = await readOnly.invoke(SETTINGS_SAVE, { revision: got.value.revision, features: {} })
  assert.equal(noEditor.ok, false)
  assert.equal(noEditor.error.code, 'deeperseek/unavailable')
  assert.equal(readOnly.state.edits, 0)

  const noEntry = createHarness({ entryPresent: false })
  const got2 = await noEntry.invoke(SETTINGS_GET)
  assert.equal(got2.value.writable, false)
  assert.equal((await noEntry.invoke(SETTINGS_SAVE, { revision: got2.value.revision, features: {} })).error.code, 'deeperseek/unavailable')

  const failing = createHarness({ editorError: new Error('reload refused') })
  const started = await failing.invoke(SETTINGS_GET)
  const failed = await failing.invoke(SETTINGS_SAVE, { revision: started.value.revision, features: {} })
  assert.equal(failed.ok, false)
  assert.equal(failed.error.code, 'deeperseek/save-failed')
  assert.match(failed.error.message, /reload refused/)

  const cancelled = new AbortController()
  cancelled.abort()
  const cancelHarness = createHarness({ signal: cancelled.signal })
  const cancelledResponse = await cancelHarness.invoke(SETTINGS_GET)
  assert.equal(cancelledResponse.ok, false)
  assert.equal(cancelledResponse.error.code, 'deeperseek/cancelled')

  // A host without the optional connection/bridge facilities still loads.
  assert.equal(installSettingsBridge({}, { settingsSnapshot() {} }, features), false)
  const brokenHarness = createHarness({ handleError: new Error('channel busy') })
  assert.equal(brokenHarness.installed, false)
  assert.ok(brokenHarness.state.warnings.some(message => message.includes('settings bridge unavailable')))
})

test('SettingsConflictError has a stable name and code for diagnostics', () => {
  const error = new SettingsConflictError()
  assert.equal(error.name, 'SettingsConflictError')
  assert.equal(error.code, 'DEEPERSEEK_SETTINGS_CONFLICT')
})
