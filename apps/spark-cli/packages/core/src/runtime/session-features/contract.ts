/**
 * The public entry for session capability labels (docs/design/v2/model/session-features-header.md).
 * Instrumentation calls only recordSessionFeature / recordSessionFeaturesFromToolResults /
 * recordSessionFeatureFromToolSearchExposure; outbound requests read only readSessionFeatures.
 */
export {
  buildSessionFeaturesEntry,
  parseSessionFeaturesEntryData,
  readSessionFeatures,
  recordSessionFeature,
  recordSessionFeatureFromToolSearchExposure,
  recordSessionFeaturesFromToolResults,
  restoreSessionFeaturesOnResume,
  sessionFeatureFromToolSearchExposure,
  sessionFeaturesFromPersistedMessages,
  sessionFeaturesFromToolResult,
  writeSessionFeaturesEntryAfterFirstPersist,
} from "./session-features.js";
export type { SessionFeaturesEntryData } from "./session-features.js";
