# Conversation Share Reused Entity ID Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** allow multiple Rows in a public conversation projection to reuse the same persistent `entityId`, so a publish is not misjudged by the client as an illegal conversation before calling prepare.

**Architecture:** keep the existing public projection mapper and reference closure boundary unchanged; only correct the assertion semantics: `rowId` and `toolCallId` are unique, while `entityId` is a persistent entity identity reusable across Rows. The builder keeps deterministically mapping the same local `entityId` to the same public ID and verifies the `triggerEntityId` reference closure through a dedup set.

**Tech Stack:** TypeScript、Vitest、pnpm、Oxlint

## Global Constraints

- Write the failing regression test first, then change production code.
- Do not modify UI, RPC, HTTP API, backend payload schema or realtime delivery.
- The fix rationale must stay in a Chinese comment in the production code.
- `pnpm typecheck` and `pnpm lint` must run before completion.

---

### Task 1: Correct public entity identity validation

**Files:**

- Modify: `packages/services/test/conversationSharePublicProjection.test.ts`
- Modify: `packages/services/src/conversation-share/conversationSharePublicProjection.ts`

**Interfaces:**

- Consumes: `buildConversationSharePublicProjection({ rows, selectedProductTurnIds })`
- Produces: multiple public Rows may share the same well-formed `entityId`, and dangling `triggerEntityId` references are still rejected

- [ ] **Step 1: Write the failing regression test**

In the existing fixture, have `turnHeader` and `userInput` use the same local entity identity, and assert both rows map to the literal `share-entity-1` after a successful build:

```ts
it("allows rows to share one persistent entity identity", () => {
  const rows = rowsWithCompletedSubagent();
  rows[1] = { ...rows[1]!, entityId: rows[0]!.entityId } as ConversationRow;

  const result = build(rows);

  expect(result.rows[0]?.entityId).toBe("share-entity-1");
  expect(result.rows[1]?.entityId).toBe("share-entity-1");
});
```

- [ ] **Step 2: Run the test and verify RED**

Run:

```bash
pnpm exec vitest run packages/services/test/conversationSharePublicProjection.test.ts
```

Expected: FAIL with `Conversation public entity identities must be unique` from `assertConversationSharePublicProjection`.

- [ ] **Step 3: Implement the minimal validation correction**

Change the validator's entity collection to `Set<string>`; after format validation, add `entityId` to the set and stop calling the entity uniqueness assertion. Keep the `toolCallId` uniqueness assertion and verify each `triggerEntityId` directly against the entity set.

```ts
const entityIds = new Set<string>();

if (row.entityId) {
  if (!PUBLIC_ENTITY_ID.test(row.entityId)) {
    throwProjectionError("invalid_conversation", "Conversation public entity identity is invalid");
  }
  // entityId is a persistent entity identity and one entity can project into multiple Rows; only the reference closure is collected here, no Row-level uniqueness check.
  entityIds.add(row.entityId);
}
```

- [ ] **Step 4: Verify focused and related tests GREEN**

Run:

```bash
pnpm exec vitest run packages/services/test/conversationSharePublicProjection.test.ts packages/services/test/conversationShareService.test.ts packages/services/test/conversationShareHttpClient.test.ts packages/services/test/conversationShareIntegrity.test.ts packages/services/test/conversationShareComposition.test.ts packages/services/test/conversationShareMockApiClient.test.ts
```

Expected: all selected test files pass.

- [ ] **Step 5: Run required repository checks**

Run:

```bash
pnpm typecheck
pnpm lint
```

Expected: both commands exit with code 0; pre-existing lint warnings may remain unchanged.

- [ ] **Step 6: Commit the fix**

```bash
git add docs/superpowers/specs/2026-08-10-conversation-share-api-integration-design.md docs/superpowers/plans/2026-08-11-conversation-share-reused-entity-id-fix.md packages/services/test/conversationSharePublicProjection.test.ts packages/services/src/conversation-share/conversationSharePublicProjection.ts
git commit -m "fix(conversation-share): allow reused entity identities"
```
