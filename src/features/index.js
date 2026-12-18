/**
 * The single registration point for kit features. Add a feature module and
 * append its definition here; the core host and bundle entry discover the
 * rest (defaults, validation, required services, per-Agent installation).
 */

import { hashlineFeature } from './hashline/index.js'
import { timelineCompactFeature } from './timeline-compact/index.js'

export const features = Object.freeze([
  hashlineFeature,
  timelineCompactFeature,
])
