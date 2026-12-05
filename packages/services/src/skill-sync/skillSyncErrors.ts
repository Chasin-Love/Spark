import {
  SKILL_SYNC_SIZE_LIMIT_ERROR_CODE,
  type SkillSyncSizeLimitErrorData,
} from "@spark/shared";

// The raw error carries only text concatenated from a byte count, so after crossing RPC the UI cannot reliably tell the export content, archive and decompression stages apart.
// Uniformly pass through the stable code and structured data, so the UI can show an actionable error in the current language.
export interface SkillSyncSizeLimitError extends Error {
  code: typeof SKILL_SYNC_SIZE_LIMIT_ERROR_CODE;
  data: SkillSyncSizeLimitErrorData;
}

export function createSkillSyncSizeLimitError(
  data: SkillSyncSizeLimitErrorData,
): SkillSyncSizeLimitError {
  const error = new Error(
    `skill sync size limit exceeded: ${data.actualBytes}/${data.maxBytes} (${data.phase})`,
  ) as SkillSyncSizeLimitError;
  error.name = "SkillSyncSizeLimitError";
  error.code = SKILL_SYNC_SIZE_LIMIT_ERROR_CODE;
  error.data = data;
  return error;
}
