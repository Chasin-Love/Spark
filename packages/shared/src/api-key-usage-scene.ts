/** The purpose a Key was created for; independent of keyType, and excludes 3 and -1 which are only sentinels for stock mapping/cache. */
export const API_KEY_USAGE_SCENE = {
  CODING_PLAN: 1,
  STANDARD: 2,
} as const;

export type ApiKeyCreationUsageScene =
  (typeof API_KEY_USAGE_SCENE)[keyof typeof API_KEY_USAGE_SCENE];
