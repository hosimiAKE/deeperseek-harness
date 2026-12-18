/**
 * Pure classification of Timeline's durable plugin records. Timeline appends
 * these records through its own storage; none of them enter the model surface.
 * Keep the names in sync with @deepseek-ai/dsh-timeline's PluginRecordMap.
 */

/** Records that change the task tree itself. */
export const TIMELINE_TASK_RECORD_TYPES = Object.freeze([
  'plugin:timeline/tree',
  'plugin:timeline/import',
  'plugin:timeline/import-ready',
  'plugin:timeline/remove',
])

/**
 * User-visible Timeline state changes, including discussions, priority,
 * selection, row delivery state, and generated reports. Report request and
 * report failure bookkeeping records are intentionally never triggers.
 */
export const TIMELINE_ALL_RECORD_TYPES = Object.freeze([
  ...TIMELINE_TASK_RECORD_TYPES,
  'plugin:timeline/select',
  'plugin:timeline/annotation',
  'plugin:timeline/delivery',
  'plugin:timeline/reply',
  'plugin:timeline/priority',
  'plugin:timeline/report',
])

/** Allowed `triggerOn` values for the feature's validated config. */
export const TIMELINE_TRIGGER_MODES = Object.freeze(['task-updates', 'all-updates'])

const TASK_RECORDS = new Set(TIMELINE_TASK_RECORD_TYPES)
const ALL_RECORDS = new Set(TIMELINE_ALL_RECORD_TYPES)

/**
 * Whether one session event is a Timeline update that should schedule a
 * compaction for the configured trigger scope.
 *
 * @param {unknown} type Session event type.
 * @param {string} [triggerOn] Validated `triggerOn` setting.
 * @returns {boolean}
 */
export function isTimelineUpdateRecord(type, triggerOn = 'task-updates') {
  if (typeof type !== 'string') return false
  if (triggerOn === 'all-updates') return ALL_RECORDS.has(type)
  if (triggerOn === 'task-updates') return TASK_RECORDS.has(type)
  return false
}
