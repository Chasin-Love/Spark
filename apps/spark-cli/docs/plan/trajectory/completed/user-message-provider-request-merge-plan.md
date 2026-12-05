# User Message Provider Request Ordering Plan

> **Status:** Complete for the 2026-06-06 ordering-only scope except the postponed first-turn attachment-vs-userContext ordering TODO. File path is kept for existing references, but the active scope is no longer adjacent user-message merge.

## Goal

Without changing the session store / UI transcript / replay storage schema, make the user messages finally sent to the model provider satisfy the currently confirmed provider-visible ordering rules:

- attachment-like / system-reminder user context bubbles in the request-local projection to before the corresponding real user prompt;
- Spark-supported file / image / url prompt attachments within the same real user turn are located before the real prompt; whether the first-turn attachment should cross the request-level userContext to be placed before the prompt is followed up separately as a postponed TODO;
- if a direct pasted image is already a block in the same real user `content[]`, the original block order is kept, and it is not handled as attachment bubble-up;
- no generic merge of adjacent `role: "user"` messages is done; this capability is kept as a postponed/future phase;
- before the provider request is output, strip the runtime metadata, and finalize the cache-control marker only on the last non-system message.

## Current Scope

This plan is responsible for:

- The user-message ordering/projection before the provider request;
- The request-local bubble-up of attachment-like runtime user entries;
- The provider-visible block order of same-turn file/image/url prompt attachments;
- The source-only runtime metadata identity judgment, avoiding the user's literal `<system-reminder>` being misjudged;
- The latest non-system message cache-control marker finalization after projection;
- The regular turn, compact summary request and goal completion verifier request use the same provider projection;
- Focused tests, prompt-trajectory E2E and repeat stability evidence.

This plan is not responsible for:

- Merging adjacent user messages into the same `content[]`;
- Adding a `ContentPart` or rewriting the session persistence schema;
- Modifying the UI/session transcript display order;
- Adding system-reminder source wording;
- ToolSearch/deferred tools、MCP instructions/resources、skill discovery；
- Exact wording, or attachment types for which Spark currently has no producer.

## Ordering Rules

- An attachment-like message bubbles bottom-up in the request-local projection, until it meets an assistant or tool-result user boundary.
- A direct pasted image is a content block of the user message itself, not an attachment message; its block order is determined by the original user content.
- Spark currently has no independent attachment message taxonomy; the provider-visible producers that take part in ordering are file / image / url prompt attachments, and the provider-visible synthetic user context marked by runtime metadata.
- Even if the user's real prompt starts with `<system-reminder>`, it must be judged as a real user by relying on runtime metadata/source, and cannot rely on a text tag heuristic.

## Stability Requirement

This is a P000-level constraint:

- The projection must be pure, deterministic, idempotent;
- It does not read time, random numbers, UUIDs, environment variables or other non-input state;
- It does not mutate `MessageHistory`, the passed-in entries, message content blocks, toolCalls or the cacheControl object;
- It does not trim, normalize, escape or rewrite existing text;
- It does not sort by alphabetic / descriptor order, and only reorders by runtime/history order and explicit bubble boundaries;
- A direct pasted image block is not moved by the attachment bubble-up logic;
- cache-control is cleaned and reset on the final provider messages: keep the system prompt's own cacheControl, clean the old cacheControl of non-system messages, and mark only the last non-system message;
- The prompt-trajectory evidence must check the exact provider-visible order/shape.

## Phases

### Phase A0: Runtime Metadata Prerequisite

**Status:** Completed by system-reminder work.

- [x] `RuntimeMessageMetadata` keeps only `{ source }`.
- [x] `RuntimeMessageEntry = { message, metadata? }` is used for the request-local projection.
- [x] `toRuntimeEntries()` deep clone metadata-bearing entries。
- [x] `toModelMessages()` stays provider-clean, and does not leak metadata.
- [x] The synthetic notice persistence/hydration can roundtrip `metadata.runtimeMessage: { source }`.
- [x] The real user / literal `<system-reminder>` badcase relies on the source metadata judgment.

### Phase A1: Provider Request Ordering Helper

**Status:** Implemented in current WIP.

- [x] Add `buildProviderRequestMessages(...)`.
- [x] Input `RuntimeMessageEntry[]`, output provider-clean `ModelInputMessage[]`.
- [x] attachment-like entries bubble to before the user run after the assistant/tool-result boundary.
- [x] Adjacent user messages are not merged.
- [x] The metadata/source/descriptor fields do not enter the provider body.
- [x] When `applyCacheControl: true`, after projection the last non-system entry gets `{ type: "ephemeral" }`; cache-control no longer carries the real_user identity signal.
- [x] Direct pasted image blocks keep their original order inside the real user content.

### Phase A2: Request Wiring

**Status:** Implemented in current WIP.

- [x] The regular turn uses the messages after provider projection.
- [x] The compact summary auxiliary request uses the messages after provider projection.
- [x] The goal completion verifier auxiliary request uses the messages after provider projection.
- [x] The `ModelRequest` event and the adapter call use the same projected messages.

### Phase A3: Same-turn Prompt Attachment Order

**Status:** Implemented in current WIP.

- [x] The live turn `buildUserContentFromTurn(...)` outputs attachment blocks before the prompt.
- [ ] TODO: On the first turn / with no assistant boundary, a prompt attachment inside the same real user `content[]` still cannot cross the request-level userContext; merely reversing the `content[]` push order cannot fix this, and a provider-only split or a request-local content projection needs to be designed separately later.
- [x] A text file/source attachment keeps using the SR12 synthetic Read reminder text.
- [x] An image attachment keeps the image block, and is located before the prompt.
- [x] A URL/resource attachment keeps the resource block, and is located before the prompt.
- [x] A direct pasted image is not included in attachment sorting; if Spark supports an independent paste image entry in the future, a producer branch should be built separately.

### Phase A4: Validation

**Status:** Complete for ordering-only scope.

- [x] Focused tests: `provider-request-messages.test.ts`、`prompt-attachments.test.ts`、`runtime-reminders.test.ts`、`runtime-tool-loop.test.ts`、`runtime-trace.test.ts`、`runtime-compact.test.ts`、`session-history-hydrator.test.ts`。
- [x] `@spark/core` typecheck。
- [x] Touched-file lint gate: provider projection / conversation / turn-loop / compact / verifier / hydrator files passed oxlint.
- [x] prompt-trajectory E2E for `user-message-provider-request-order` with both OpenAI-compatible and Anthropic Messages snapshots.
- [x] prompt-trajectory E2E for `user-message-pasted-image-order` verifies pasted inline image placeholder stays after the real prompt text.
- [x] Review generated request bodies for exact ordering and absence of runtime metadata.

Validation note: package-level `pnpm --filter @spark/core lint` still fails on pre-existing `max-lines` errors in `src/workflow/lifecycle.ts` and `src/subagent/runner.ts`; touched files pass targeted oxlint.

## Postponed

| Item | Why postponed |
| --- | --- |
| Adjacent user-message merge | Temporarily removed, to avoid provider-visible shape churn and cache instability; if re-enabled in the future, it needs a separate phase, a separate cache-stability E2E and an Anthropic Messages request shape review. |
| First-turn attachment vs request-level userContext ordering | Not changed for now; currently a file/url/local-image attachment inside the same real user `content[]` can be located before the real prompt, but cannot cross the preceding request-level userContext. Merely reversing the push order would become `userContext -> prompt -> attachment`, which is even worse; in the future a separate provider-only split or request-local content projection scheme is needed. |
| Full attachment taxonomy | Only handles the current Spark-supported file/image/url/system-reminder context; other attachment types are brought in once a corresponding producer exists. |
| Native session store content[] refactor | The current goal is the request-local provider projection, and does not change the persistence/UI transcript. |

## Prompt-trajectory Evidence

Current testcase:

```bash
pnpm --filter @spark/prompt-trajectory record -- --fixture testcases/user-message-provider-request-order/fixture.json --out out/user-message-provider-request-order/integration-e2e-final
pnpm --filter @spark/prompt-trajectory record -- --fixture testcases/user-message-pasted-image-order/fixture.json --out out/user-message-pasted-image-order-latest
```

Expected derived snapshots per trajectory:

- `*.openai_request_body.json`
- `*.anthropic_request_body.json`

The expected provider-visible shape is attachment/context before real prompt, adjacent user messages still separate, and cache-control follows the latest non-system provider message rule.

Observed evidence:

- `out/user-message-provider-request-order/integration-e2e-final/trajectories/0001.openai_request_body.json`
- `out/user-message-provider-request-order/integration-e2e-final/trajectories/0001.anthropic_request_body.json`
- `out/user-message-pasted-image-order-latest/trajectories/0001.openai_request_body.json`
- `out/user-message-pasted-image-order-latest/trajectories/0001.anthropic_request_body.json`
- OpenAI-compatible snapshot keeps adjacent user messages separate.
- Anthropic Messages snapshot represents the provider-normalized adjacent-user content block shape.
- Pasted image order snapshot keeps the real prompt text before the pasted image placeholder.
