/**
 * Every format the runtime knows; a plugin opens the subset in its profile.
 * A separate file: profile.ts and contract.ts both need the format list, and putting it in contract.ts would form a circular dependency.
 */
export const ALL_KINDS = ["docx", "xlsx", "pptx", "pdf"] as const;
export type DocKind = (typeof ALL_KINDS)[number];
