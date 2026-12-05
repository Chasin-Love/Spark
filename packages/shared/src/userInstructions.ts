/** The byte limit of user custom instructions (~/.spark/AGENTS.md, "Personalization" in the settings page). 
 * Kept consistent with the read truncation on the CLI side: DEFAULT_MAX_BYTES of apps/spark-cli/packages/adapters/src/context/index.ts
 * (100KB, the Agent silently does not read the excess). Changes on the two sides must be synced;
 * the service layer does the final validation by this constant, to prevent other RPC callers from bypassing the UI and writing over-limit content.*/
export const USER_INSTRUCTIONS_MAX_BYTES = 100 * 1024;

/** The error code thrown when saveUserInstructions rejects over-limit content. */
export const USER_INSTRUCTIONS_TOO_LARGE_ERROR_CODE = "user_instructions_too_large";
