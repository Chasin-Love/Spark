export const SKILL_SYNC_SIZE_LIMIT_ERROR_CODE = "SKILL_SYNC_SIZE_LIMIT_EXCEEDED" as const;

export type SkillSyncSizeLimitPhase = "selected-content" | "archive" | "extracted-content";

export interface SkillSyncSizeLimitErrorData {
  actualBytes: number;
  maxBytes: number;
  phase: SkillSyncSizeLimitPhase;
}

/** Data sync: the size limit of a single skill directory; above it, it is marked as not syncable and no hash is computed. */
export const SKILL_DATA_SYNC_MAX_ITEM_BYTES = 20 * 1024 * 1024;

/** Data sync: the result of a skill export, and also the input of an import. */
export interface SkillDataSyncPayload {
  archive: Uint8Array;
  sourceHomeDir: string;
  items: Array<{
    key: string;
    name: string;
    /** The relative directory inside the archive, i.e. the directory of the source side relative to the skill root. */
    directoryName: string;
    enabled: boolean;
  }>;
}
