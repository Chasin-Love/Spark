# Signature repair only changes this request's copy; later requests may fail once first, every time

Status: done

## Symptom

When an Anthropic Messages request is rejected over thinking blocks (HTTP 400, `not created in this conversation` / `bound to a different conversation` / invalid signature), the adapter strips the signed reasoning and resends once. The original spec says this repair only applies to this request's copy and does not change MessageHistory or persisted messages ([anthropic-reasoning-history-replay.md](../../../apps/spark-cli/docs/design/v2/model/anthropic-reasoning-history-replay.md)「Signature rejection」）。

The thinking blocks in history stay unchanged, so every later request carries them again:

```text
Request N   → 400 (thinking blocks rejected) → local copy strips reasoning → resend succeeds
Request N+1 → 400 (history unchanged, rejected again) → strip once more     → resend succeeds
...
```

Result: each turn adds one failed request and one zero-delay retry, and the model never sees earlier thinking.

## Confirmed

- Confirmed trigger (Anthropic official docs "Preserved thinking"): Anthropic models 5.1 and later only accept replayed thinking blocks when `system`, `tools` and all messages before them are unchanged. When the client writes its own summary and keeps recent turns verbatim (the kept segment of auto/reactive compaction), the thinking in the kept segment always goes stale. Accounts created on or after 2026-08-31 return 400，更早的账号默认放行。
- The docs also say: a removed block cannot be put back; after putting it back, thinking generated in its absence also goes stale. So when only this request's copy changes, the next request must 400 again.
- The repair method is kept: strip all signed reasoning in this request and resend. Third-party compatible endpoints do not always return the failing block's position, so stripping only one block is not general.
- Chosen approach: after a successful repair, record `signedReasoningReset` on the assistant message this request produced (live entry and `AssistantMessageInfo.metadata`); later request projections strip all signed reasoning before the last marker, byte-identical to the prefix the repair sent. Spec: see "Keeping removed reasoning out".

## Comments
