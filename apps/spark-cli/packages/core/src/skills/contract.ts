/**
 * Public contract of skill-live-catalog: the session reads a snapshot of the skill directory and appends an incremental list by history only.
 * The directory source is the adapters' live catalog (SkillPort.currentCatalog); no IO is done here.
 */

/**
 * The persisted skill-list increment: the skill display names this announcement lists and the whole-line fingerprints, two arrays of equal length.
 * Recovery trusts only structured data and does not infer announced lines from the body. Lenient fields, ignored when read by an older version.
 */
export interface SkillsListingDelta {
  names: string[];
  fingerprints: string[];
}
