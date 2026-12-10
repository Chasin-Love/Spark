/**
 * The selection-comment module manifest (architecture-governance managed module).
 * Layer: ui. When changing requires, update architecture-policy.yaml in sync (the checker validates that the two agree).
 */
export const selectionCommentModule = {
  id: "selection-comment",
  requires: ["ui"],
  provides: ["selection-comment"],
  publicEntrypoints: ["index.ts", "contract.ts"],
} as const;
