# 01 - Native ToolSearch: a disabled tool is still re-declared in place after leaving the catalog

Status: wontfix

## Symptom

In the 2026-11-16 mac conversation E2E, three ToolSearch cases failed in native mode and passed in local mode:

| Case                                                                        | Assertion                                                | Result |
| --------------------------------------------------------------------------- | -------------------------------------------------------- | ---- |
| `tools/conversation-session-toolsearch-cli.test.ts` TS02                    | after `--disallowedTools=TodoRead` the resume request has no TodoRead | still present |
| `tools/conversation-session-toolsearch-feedback.test.ts` TS12-RESULT native | invalid reference count is 0                             | 2    |
| `tools/conversation-session-toolsearch-recovery.test.ts` TS04               | after the MCP is disabled the request has no such MCP tool | still present |

## Static analysis (not confirmed by runtime capture)

- The [ToolSearch design](../../../apps/spark-cli/docs/design/v2/tool/19-tool-search.md) "historical definition delivery" rule says: a tool whose definition was already delivered is re-declared in place after leaving the catalog. Implementation at `apps/spark-cli/packages/core/src/tool/search/exposure.ts:209-213` (the departed branch) and `:144` (references are no longer stripped when a retained definition exists).
- The resident MCP branch checks `input.registry?.get(...)`; the departed branch does not. So tools the user explicitly disabled with `--disallowedTools`, or whose MCP is disabled, also get re-declared.

## To decide

Whether a user-explicitly-disabled tool counts as "leaving the catalog":

- It does: this is by design; only change the three cases' assertions.
- It does not: the departed branch needs to exclude disabled tools, which is a product bug.

## Source

Failure triage of mac conversation job `ci-conversation-341152-1138993` (ff3ecc47).

## Comments

### Conclusion (2026-11-18): by design

staging's 08285def11 (test(e2e): follow async MCP startup contracts) updated these three cases and the
case catalog per the current design: a Native cold restore keeps the delivered historical definitions and references, and executability is decided by the current permissions at call time (a real call after disabling
gets `No such tool available`, and real execution succeeds after re-enabling). So "a disabled tool is still in the request" is not a product bug, and `exposure.ts` is unchanged.
