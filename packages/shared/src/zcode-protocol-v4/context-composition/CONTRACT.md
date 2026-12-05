# context-composition

Lets consumers outside the App (the first being the extension process) read "how much each part of the current model request takes": category, entry name, and size, never contents. Full spec: \`apps/spark-cli/docs/design/v2/model/context-composition.md\`.

This module has four parts:

- This directory's \`contract.ts\`: wire format schema and pure functions (fine category -> ring coarse category projection).
- CLI \`core/src/runtime/context-composition/\`: classification pure functions, request composition state, draft dry-run.
- CLI \`bootstrap/src/zcode-protocol/context-composition/\`: revision tracker and \`v4/conversation/contextComposition\` handling.
- \`packages/services/src/spark-agent/contextCompositionClient.ts\`: App-side query, change notification, and model request metrics notification.

Invariants:

- One breakdown: the ring's \`contextUsageBreakdown\` and the query result come from the same classification pass, and coarse categories only project from \`contextCompositionUsageSource\`; the ring's 7-value enum is not extended.
- Names and sizes only: entry names cap at 200 chars, at most 50 entries per category, zero-value categories are not returned.
- The only owner of revisions is the CLI protocol layer tracker; multiple changes within one event-loop turn of one session merge into one notification, with no timer.
- Dry-run has no side effects: no store writes, no history, no requests, and a draft does not become a persistent session.
- existing-only: queries do not cold-start a CLI or restore sessions; an old CLI's method-not-found is treated as \`null\` on the App side.
- Evolution: the wire format is strict; new fields or categories make old Apps fail parsing, so a new method or capability bit is required.
