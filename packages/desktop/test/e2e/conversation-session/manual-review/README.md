# Conversation Session Manual Review E2E

\`manual-review/pending/\` holds conversation cases that have not yet completed manual product-expectation confirmation.

> **V4 formal gate cleanup (2026-07-11, Task 2)**: another 32 actual callers
> of \`prepareConversationE2E()\` legacy formal specs were moved as-is into \`pending/\` without deleting or rewriting
> business assertions. The current conversation-session has 121 specs: 29 formal, 92 pending;
> formal no longer precisely imports the old aggregate helpers and no longer calls \`prepareConversationE2E()\`.
> These 32 moved specs are kept only as material for later per-domain migration and as a manual review entry, not as current V4
> formal gate evidence.

> **v4 hard-cutover downgrade marker (2026-07-05, delete wave 1)**: all 41 gate specs from the original main directory were moved wholesale into \`pending/\`.
> Reason: after the v4 vertical cut the old UI (\`ChatView\` / \`TID_CHAT_*\` testids) was deleted, and these specs' DOM assertions all went stale;
> per the disposal in \`docs/v4-refactor/11-deletion-plan.md\`, the cases' product semantics remain governed by
> \`docs/conversation-session-case-catalog.md\`; during M4 they are rewritten one by one per the catalog with
> v4 testids (\`TID_V4_*\`, see \`packages/shared/src/test-ids.ts\`) and moved back to the main directory, with coverage matrix evidence rebuilt in sync.

These specs' job is to execute user paths automatically and leave UI / network / log / session artifacts for case-by-case manual review. They are not part of the default conversation quality gate; after review completes and deterministic assertions are filled in, the specs move back into \`packages/desktop/test/e2e/conversation-session/\`.

The graduation flow and fixture directory conventions are in \`docs/testing/conversation-session-e2e-development-workflow.md\`.

Default manual review standard: unless a case explicitly says to verify fault / negative / error recovery, a \`ChatViewErrorBanner\` / \`ChatErrorBanner\` appearing during the run means the positive case fails.

How to run:

```bash
SPARK_E2E_MANUAL_REVIEW=1 pnpm --filter @spark/desktop test:e2e
```

A single case:

```bash
SPARK_E2E_MANUAL_REVIEW=1 pnpm --filter @spark/desktop test:e2e -- --spec './test/e2e/conversation-session/manual-review/pending/<case>.test.ts'
```

Pending specs with case-local fixtures can run contract checks before graduation:

```bash
pnpm --filter @spark/desktop e2e:fixture:check -- --spec \
  './test/e2e/conversation-session/manual-review/pending/<case>.test.ts'
```

The fixture JSON's \`spec\` points fixedly at \`./test/e2e/conversation-session/<case>.test.ts\`, the
canonical formal target after future graduation, and does not duplicate the current pending path. Pending cases with case-local fixtures automatically use
replay; only cases without fixtures use live/capture. The full coverage entry for formal and pending is the repo-root
\`pnpm test:e2e:all:coverage\`; only when a real \`E2E_PROVIDER_API_KEY\` is configured does the entry attach
the standalone real provider smoke; otherwise that external-environment item is explicitly skipped.
