# OpenAI-compatible Leading system message Merge Design

## Feature/change summary

| Field | Value |
| --- | --- |
| Change | Before an OpenAI-compatible request is sent, merge the leading consecutive system messages into one |
| User-visible surfaces | No direct UI change; old-style chat templates no longer error on multiple leading system messages or keep only the last one |
| Existing code owners | `apps/spark-cli/packages/adapters/src/model/transform.ts`、`system-message-compat.ts` |
| Evidence | adapter unit tests and the real `@ai-sdk/openai-compatible` fake-fetch wire body |
| Out of scope | Anthropic, OpenAI Responses, gateway/custom provider, core ContextBuilder, mid-conversation system semantics |

## Background and Root Cause

Core ContextBuilder intentionally generates three system message segments - CLI prefix, stable body and dynamic body -
for different stability and cache boundaries. The AI SDK's OpenAI-compatible Chat Completions converter sends these messages one by one,
and does not merge them for the caller.

OpenAI-compatible constrains only the HTTP shape, not the backend model's chat template. Some old-style templates accept only
one leading system; others overwrite earlier values while iterating multiple system messages. So multi-segment system must stay inside
provider-neutral core, but needs normalization at the OpenAI-compatible adapter's serialization boundary.

## Clarification log

| Round | Question | User answer | Boundary fixed | Follow-up needed |
| --- | --- | --- | --- | --- |
| 1 | Whether multiple system messages can be merged before an OpenAI-compatible request | The user confirmed yes and asked for implementation | This is a compatibility fix and does not change core prompt assembly | no |
| 1 | Whether mid-conversation system messages should also be hoisted to the front | Accepted the research conclusion: only merge leading consecutive system | Changing a system's causal position is forbidden | no |
| 2 | Whether to reject system messages after the leading prefix | The user confirmed this validation is over-guarding and asked to remove it | The adapter only merges the leading prefix; mid-conversation system passes through verbatim | no |

## Request Contract

Executed only when `providerKind === "openai-compatible"`:

1. Starting at message index 0, identify the consecutive system prefix.
2. When the prefix has two or more system messages, join the texts in original order with the exact separator `\n\n`; no trim,
   no sorting, no whitespace loss.
3. The merged result takes the position of the original first system; the content and order of other user, assistant and tool messages are unchanged.
4. With 0 or 1 leading system messages, no extra transformation is created.
5. If a system appears again after the leading prefix ends, keep its original position and content; the adapter does not hoist, demote,
   rewrite or reject mid-conversation system.
6. Anthropic, OpenAI, gateway and custom providers keep the original multi-segment system.
7. Core ContextBuilder keeps multi-segment system, avoiding breaking Anthropic cache boundaries.

```text
provider-neutral core          adapter                         HTTP wire
system(prefix)  ┐
system(stable)  ├─ openai-compatible ─> system(prefix\n\nstable\n\ndynamic)
system(dynamic) ┘                                  │
user / assistant / tool ───────────────────────────┴─> original order unchanged

non OpenAI-compatible ─────────────────────────────────> all kept verbatim
user ... system(mid-conversation) ─────────────────────> passed through at original position, no hoist
```

## Domain scope and high-risk cross-products

| Domain | Include? | Decision |
| --- | --- | --- |
| Model/provider/runtime config | yes | `providerKind` is the only enable switch; the conversion is owned by the adapter |
| Conversation/session behavior | limited | only message order is protected; session/history/persistence are not modified |
| Mobile remote/replayable | no | desktop and mobile ultimately share the agent adapter; delivery semantics unchanged |
| Workspace identity | no | workspace-related fields are not read |
| Protocol/schema | no | `ModelInputMessage` and `@spark/protocol` are both unchanged |

The only high-risk cross-product is provider kind x system position x system count. Client, workspace and stream/generate
are all folded by the same adapter normalization function and are not expanded into independent product states.

## Candidate combinations and pruning

| Candidate ID | Provider | Input shape | Expected effect | Status |
| --- | --- | --- | --- | --- |
| OCS-01 | OpenAI-compatible | 0 system messages | converted as-is | accepted |
| OCS-02 | OpenAI-compatible | 1 leading system | converted as-is | accepted |
| OCS-03 | OpenAI-compatible | 2+ leading system | merged into one, order and text unchanged | accepted |
| OCS-04 | OpenAI-compatible | system after user | original position and content kept, no hoist | accepted |
| OCS-05 | Anthropic/OpenAI/gateway/custom | 2+ leading system | not merged | accepted |
| OCS-06 | generate/stream | same message input | same result via shared `toAiSdkMessages` | accepted |

The following combinations are pruned: desktop/mobile, local/remote, continuous/replayable, workspace identity. They all decide
transport or runtime ownership before the request enters the adapter and do not change this design's pure message/providerKind input.

## Accepted cases

| Case ID | Setup | Action | Assertions | Evidence layers | E2E status |
| --- | --- | --- | --- | --- | --- |
| OCS-01/02 | OpenAI-compatible, 0/1 system | call message transform | count and content unchanged | unit | adapter unit |
| OCS-03 | three leading system + ordinary history | call transform and real SDK generate | wire has only one system, later roles/order unchanged | unit + network body | adapter wire |
| OCS-04 | system inserted after user | call transform | original position and content kept, leading prefix still merges normally | unit | adapter unit |
| OCS-05 | Anthropic two leading system | call transform | still two system | unit | adapter unit |

No conversation-session E2E catalog/matrix is added: this fix adds no user-interaction state, and the real SDK wire test already directly
covers the final acceptance surface; a desktop E2E would only repeat the adapter request contract.

## Implementation Boundary

- Provide a dedicated pure function in `system-message-compat.ts`, called before `toAiSdkMessages()` enters per-role conversion.
- Do not modify `buildProviderRequestMessages()`; keep core/provider projection neutral.
- Do not parse and rewrite unknown bodies in the final JSON fetch wrapper; the typed message boundary preserves role and order constraints.
- The merged system inherits the last leading system's cache-control marker. That marker only projects to Anthropic
  provider options and does not affect the OpenAI-compatible wire; it is kept to avoid pointless drift in the adapter's intermediate state.

## Verification

- `model-transform.test.ts`: OCS-01 through OCS-05.
- `openai-compatible-system-messages-wire.test.ts`: real SDK fake fetch, asserting the final `messages`.
- `pnpm --filter @spark/adapters typecheck`。
- Root `pnpm typecheck` and `pnpm lint`.
