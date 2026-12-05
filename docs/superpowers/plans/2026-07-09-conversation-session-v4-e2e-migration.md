# Conversation Session V4 E2E Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade the conversation-session E2E suite after the v4 refactor by retiring old ChatView-helper assertions, rewriting still-valid product semantics against v4 helpers, and keeping the case catalog plus coverage matrix ahead of executable test changes.

**Architecture:** Treat `docs/conversation-session-case-catalog.md` as the product-semantics source of truth and `docs/testing/conversation-session-e2e-coverage-matrix.md` as the automation coverage ledger. Formal v4 E2E must use `packages/desktop/test/e2e/helpers/v4-conversation.ts` and `TID_V4_*` for root/composer/message/queue/action state, plus case-local fixtures and deterministic replay. Specs that still call `prepareConversationE2E()` or import the old aggregate helper are migration corpus only after the 2026-07-05 v4 hard cut. Compatible tool/history/toolbar/summary-panel test ids and focused helper submodules may remain in V4 formal specs.

**Tech Stack:** WebdriverIO desktop E2E, v4 conversation projection protocol, provider replay fixtures, TypeScript, pnpm audit scripts, Docker headless verification.

## Global Constraints

- Update `docs/conversation-session-case-catalog.md` and `docs/testing/conversation-session-e2e-coverage-matrix.md` before creating, rewriting, or deleting conversation-session E2E specs.
- Do not leave old ChatView-helper specs in the default formal gate. A migrated case is either a v4 formal spec, a documented manual-review/pending item, or a documented product-semantics deletion.
- Preserve desktop `desktop-continuous` and mobile `web-remote-replayable` boundaries. Replayable recovery checks must not be asserted against the desktop continuous main chain unless the catalog explicitly says so.
- Use case-local fixtures under the relevant E2E fixture directory. Do not add new provider-basic style shared fixtures.
- Use absolute imports and existing helper APIs. Any missing helper should be added to the v4 helper layer first, not duplicated inside specs.
- For UI-affecting E2E work, read root `DESIGN.md` before touching `packages/ui`; this migration plan does not modify UI code.
- Final implementation must run `pnpm typecheck` and `pnpm lint`. Focused E2E rewrites must also run their replay fixture and, when promoted to gate, Docker headless verification.

## Current State Baseline

- After Task 2 completed on 2026-07-11 there are 121 conversation-session specs in total: 29 formal, 92 `manual-review/pending`.
- The 32 legacy formal specs that actually call `prepareConversationE2E()` have been demoted back to pending as-is; files in formal that exactly import the old aggregate helper or call `prepareConversationE2E()` are both 0.
- After Task 3 completed on 2026-07-11, all 29 V4-compatible formal specs have an exact case manifest and case-local provider fixture: formal/manifest/case-local fixture = 29/29/29, per-spec fixture check = 29 pass, 0 error. The 29 fixtures register 32 case-specific title sidecars in total (3 dual-session split cases carry 2 each), so the default replay's title request no longer falls back to the legacy `provider-basic.json`. This admission only proves the deterministic input contract is complete; it does not raise coverage status.
- `manual-review/pending` (including the 32 legacy specs moved in this round) can only serve as migration corpus or manual review evidence; it must not be stated as passing the current V4 formal gate.
- Task 1's RED baseline on 2026-07-11 was `pnpm audit:conversation-session-coverage` failing: the roadmap lacked A11/B08/B09/D11, the already-covered E10 was still listed with a misplaced status, and 4 generated Markdown files were stale. Task 1 only fixed doc facts and the audit; it moved no spec, added no manifest and changed no CI/Docker scripts.
- The old 111/56/55/28/28 statistics, Task 1's 121/61/60/29/32/25 inventory and the 28-row initial triage table below only keep historical analysis value; execution and acceptance after Task 2 uniformly follow the 121/29/92/0 legacy formal/25 admission gap numbers above.

## 2026-07-11 Execution Waves

This section is the execution order of the currently splittable task briefs. It supersedes the old statistics in the earlier task numbering below, but does not change the overall catalog-first, matrix-first and V4 helper constraints.

```text
Task 1 docs/audit baseline
        |
        v
Task 2: 32 legacy formal -> manual-review/pending
        |
        v
Task 3: 29 V4 formal admissions (25 of them backfilled with manifest/fixture)
        |
        v
Task 4 audit guard: stop legacy/pending from being counted as V4 formal
        |
        v
Task 5 CI / Docker path fixes (Docker not run this round)
        |
        v
Task 6 non-Docker replay + typecheck + lint + full gates
```

| Wave | Status | Boundaries and outputs |
| --- | --- | --- |
| Task 1: docs baseline | completed (2026-07-11) | Fixed catalog/matrix/roadmap facts and mechanically regenerated the decision docs; `pnpm audit:conversation-session-coverage` passes. No test code, CI or Docker changed, Docker not run. |
| Task 2: legacy formal demotion | completed (2026-07-11) | The 32 legacy formal specs actually calling `prepareConversationE2E()` were moved as-is to `manual-review/pending`; `conversation-session-v4-load-older` switched to the V4 helper's safe task selection, `conversation-session-fork-merged-assistant` stays formal. |
| Task 3: V4 admission | completed (2026-07-11) | All 29 V4-compatible formal specs passed the fixture check one by one; the 25 gaps were backfilled as real case manifests, registering 72 case-local synthetic requests (63 `fast-text`, 9 `controlled-stream`, including 28 titles); the full 29 manifests total 85 requests (75 `fast-text`, 10 `controlled-stream`, including 32 titles), formal/manifest/case-local fixture = 29/29/29. No WDIO replay/Docker run, and no coverage status raised by admission. |
| Task 4: audit guard | completed (2026-07-11) | Added a reusable formal admission inspector and real-temp-dir focused tests; legacy helper, manifest/fixture/path/policy/synthetic reason and request ledger id/order/metadata gaps in direct-root formal block `pnpm audit:conversation-session-coverage --check`. Currently 29 admitted / 0 rejected / 92 pending, and pending/legacy do not count toward formal admission; no coverage status raised, no WDIO/Docker run. |
| Task 5: CI / Docker paths | completed (2026-07-11) | macOS/Windows manual CI switched to the direct-root formal glob and the old quarantine was deleted; Docker default smoke dropped the old conversation path, the historical diagnostic preset was retired, and `conversation-session-verified` is explicitly unavailable without current V4 Docker evidence; an empty set can be atomically written into the preset and doc table by the admission tool. 31 focused tests and an independent re-review passed. This execution round does not run Docker and does not write the 29 non-Docker admitted formal as Docker verified. |
| Task 6: non-Docker verification | pending | Run case-local/default replay, fixture check, coverage audit, `pnpm typecheck`, `pnpm lint` and the applicable non-Docker full gates; Docker risks and pending verification listed separately. |

## State And Evidence Flow

```text
catalog product semantics
        |
        v
coverage matrix row status
        |
        v
old formal / pending spec inventory
        |
        +--> obsolete product behavior ----> catalog/matrix deletion note
        |
        +--> still-valid behavior ---------> v4 helper rewrite
        |
        +--> covered by newer v4 spec -----> matrix evidence merge
        |
        v
focused replay fixture run
        |
        v
desktop continuous gate evidence
        |
        v
optional mobile replayable check where catalog requires it
```

## P0 Formal Old-Helper Triage Matrix (initial 28-row historical list)

This table was formed under the old baseline and only covers the 28 formal legacy specs identified at the time. When executing Task 2 on 2026-07-11, the new inventory of 32 legacy formal must be the full set: generate the complete inventory first, then decide the demotion path; do not process only this table's 28 rows and then declare the formal gate clean.

| # | Old formal spec | Current semantics | Migration action |
|---|---|---|---|
| 1 | `conversation-session-agent-step-message-scope.test.ts` | Same-session second completion should only count agent steps for the current user message. | Rewrite as v4 formal with projection/timeline evidence and provider request assertions. Keep as independent case because it guards turn scoping. |
| 2 | `conversation-session-ask-user-question-custom-click-multi-question.test.ts` | Multi-question custom answers submitted by click should preserve every answer. | Merge into a v4 AskUserQuestion custom-answer spec that drives `V4InteractionDialogs`. Preserve the click path as one row in the new spec. |
| 3 | `conversation-session-ask-user-question-custom-enter-manual-multi-question.test.ts` | Multi-question custom answers submitted by Enter should preserve manual typing. | Merge into the same v4 AskUserQuestion custom-answer spec. Keep manual typing because it catches IME/text-control regressions. |
| 4 | `conversation-session-ask-user-question-custom-enter-multi-question.test.ts` | Enter on a non-final custom question advances rather than prematurely submitting. | Rewrite with v4 keyboard semantics and explicit dialog step assertions. |
| 5 | `conversation-session-ask-user-question-custom-enter-single-question.test.ts` | Enter on a single custom question submits immediately. | Rewrite with v4 single-question fixture; can live beside the multi-question v4 spec. |
| 6 | `conversation-session-ask-user-question-custom-mixed-manual-multi-question.test.ts` | Mixed mouse and Enter custom answers should not drop middle questions. | Merge into v4 AskUserQuestion keyboard/mouse spec; keep as a distinct scenario inside that file. |
| 7 | `conversation-session-ask-user-question-keyboard-navigation.test.ts` | Custom Enter, Escape return, arrow preselect, Space/Enter option selection. | Rewrite as v4 dialog keyboard-navigation spec. Do not rely on old ChatView focus order. |
| 8 | `conversation-session-background.test.ts` | Background Agent/Bash, task notification, queue/send-now, goal verifier, child tool updates, stop behavior. | Split. Keep notification/queue/stop/goal semantics, but divide into smaller v4 specs and native projection tests. Remove obsolete old-row rendering assertions. |
| 9 | `conversation-session-bash-read-state.test.ts` | Bash read followed by Edit should surface stale-read protection and formatter hint. | Rewrite against v4 tool cards plus filesystem evidence. Keep as formal because it protects tool-state correctness. |
| 10 | `conversation-session-built-in-subagent-model-overrides.test.ts` | Built-in subagent model override should reach the child provider request. | Rewrite as v4 send helper plus provider request inspection. UI assertions are secondary. |
| 11 | `conversation-session-composer-prefix-routing.test.ts` | `@`, `$`, slash, subagent, and skill mentions route through composer suggestions. | Compare against `conversation-session-v4-composer-toolbar.test.ts`; rewrite only uncovered `@`/`$`/subagent/skill routing. Merge duplicated slash coverage into the matrix. |
| 12 | `conversation-session-file-tools-atomic-write.test.ts` | Write/Edit must preserve POSIX executable bit. | Rewrite as v4 formal with filesystem mode assertions. Keep provider fixture local. |
| 13 | `conversation-session-fork-merged-assistant.test.ts` | Fork after tool-call final visible assistant should preserve final reply and handoff file. | Rewrite as v4 fork spec and keep marked as bug-candidate until `E10` passes. This is a priority failing probe. |
| 14 | `conversation-session-markdown-table-layout.test.ts` | Markdown table layout, copy, download, and preview behavior. | Rewrite only v4 `MessageResponse` behaviors still present in product. Move pure visual parity into UI component tests if E2E is brittle. |
| 15 | `conversation-session-model-switch-image-strip.test.ts` | Switching to a non-image model strips image input before provider request. | Rewrite with v4 composer/model controls and provider request verification. Keep because it protects model-capability projection. |
| 16 | `conversation-session-native-file-picker-attachments.test.ts` | Native file picker attachment boundaries for text/image/file selection. | Rewrite with v4 composer attachment surfaces. Desktop-only native picker behavior remains formal. |
| 17 | `conversation-session-oversized-inline-image-attachment.test.ts` | Oversized image attachment limits and error surface. | Rewrite with v4 composer attachment validation. Keep provider non-send assertion for rejected input. |
| 18 | `conversation-session-plan-approval-feedback-user-message.test.ts` | Custom `ExitPlanMode` feedback persists as a visible user message. | Rewrite with v4 plan approval dialog and user row assertion. |
| 19 | `conversation-session-plan-file-compact-continuity.test.ts` | Plan file produced by `ExitPlanMode` remains visible after manual compact. | Rewrite with v4 compact flow. Ensure desktop continuous compact does not adopt mobile replayable gap recovery semantics. |
| 20 | `conversation-session-plan-mode-capabilities.test.ts` | Plan mode blocks mutating tools, permits reads, and decline stops the current turn. | Split into runtime policy assertions and one v4 UI decline-flow spec. |
| 21 | `conversation-session-plan-mode-mcp-permission.test.ts` | Plan mode allows non-destructive MCP and rejects destructive MCP. | Rewrite or move to native protocol test if no UI behavior is required. Keep permission dialog evidence only for the visible user path. |
| 22 | `conversation-session-read-session-context-timeout.test.ts` | Slow lite extraction over 45s still lets current turn complete. | Prefer native runtime/protocol test plus one v4 timeline completion assertion. Avoid relying on old spinner text. |
| 23 | `conversation-session-subagent-interaction-delegate.test.ts` | Child AskUserQuestion and permission requests delegate to parent. | Rewrite against v4 interaction and permission dialogs. Preserve owner/delegation semantics. |
| 24 | `conversation-session-subagent-prompt-assembly.test.ts` | Subagent system prompt assembly shape. | Rewrite as v4 send/provider request evidence. UI timeline assertion is unnecessary unless catalog says visible content matters. |
| 25 | `conversation-session-subagent-provider-registry-cold-start.test.ts` | Alternate provider cold start should work for subagent. | Rewrite with v4 send helper and provider registry evidence. Keep cold-start isolation fixture. |
| 26 | `conversation-session-title-generation-timeout.test.ts` | Skill-link starting message and slow title sidecar writes task title within timeout. | Rewrite with v4 title/sidebar evidence. Keep timeout generous and fixture deterministic. |
| 27 | `conversation-session-tool-error-surface.test.ts` | Failed tool card shows real provider root cause and does not block sibling tool. | Rewrite with v4 tool card selectors and sibling completion assertion. |
| 28 | `conversation-session-webfetch.test.ts` | `WebFetch` `HttpClientPort` success injects tool result into the turn. | Rewrite with v4 tool card plus provider/tool-result evidence. |

## Pending Old-Helper Batch Order

| Batch | Count | Scope | Decision |
|---|---:|---|---|
| main-queue-stop | 11 | Queue, Send Now, stop, interrupted/running actions. | Triage immediately after P0 because many semantics now have v4 coverage and some old cases should merge into `conversation-session-v4-queue*` or `conversation-session-v4-stop-queue*`. |
| compact | 7 | Manual compact, context continuity, plan continuity. | Migrate after plan-mode P0 cases so compact assertions share helpers. |
| goal | 6 | Goal state, verifier, reminders. | Migrate with background split because goal verifier interacts with background work. |
| fork-edit | 3 | Edit/fork branch behavior. | Handle with `E10` failing fork case first, then port remaining pending rows. |
| model-provider | 22 | Provider/model selection, media capability, registry. | Migrate after model switch image-strip and subagent provider P0 cases establish fixture patterns. |
| tools-subagent-plan | 21 | Tool cards, subagents, permissions, plan mode. | Migrate in small semantic groups; avoid one giant resurrection PR. |
| composer-rendering | 5 | Composer routing and markdown/rendering. | Migrate only uncovered rows after v4 composer/toolbar/table audit. |
| other | 7 | Misc runtime/session continuity. | Triage after formal gate is clean. |
| multi-session-config | 1 | Config and multiple sessions. | Keep pending until v4 multi-pane/session binding coverage is confirmed. |

## Task 1: Normalize Documentation Baseline

**Files:**
- Modify: `docs/conversation-session-case-catalog.md`
- Modify: `docs/testing/conversation-session-e2e-coverage-matrix.md`
- Modify: `docs/testing/conversation-session-decision-review-queue.md`
- Modify: `docs/testing/conversation-session-next-decision-review.md`
- Modify: `docs/testing/conversation-session-next-decision-answer-template.md`

**Interfaces:**
- Consumes: current audit output from `pnpm audit:conversation-session-coverage`.
- Produces: catalog and matrix counts that match the audit script, with known missing rows explicitly listed.

- [x] **Step 1: Fix abbreviation drift**

Replace unknown `MR` references for `I22`/`I23` with an abbreviation defined in the matrix legend or add a documented abbreviation entry if `MR` is the intended canonical evidence source.

- [x] **Step 2: Regenerate stale review docs**

Use the existing repository script that generated the decision-review docs. If the script name is unclear, locate it with:

```bash
rg "decision-review|next-decision|conversation-session-coverage" package.json packages docs scripts
```

- [x] **Step 3: Run the audit**

```bash
pnpm audit:conversation-session-coverage
```

- [x] **Step 4: Commit docs baseline**

```bash
git add docs/conversation-session-case-catalog.md docs/testing/conversation-session-e2e-coverage-matrix.md docs/testing/conversation-session-decision-review-queue.md docs/testing/conversation-session-next-decision-review.md docs/testing/conversation-session-next-decision-answer-template.md
git commit -m "docs(testing): normalize conversation session coverage matrix"
```

## Task 2: Remove Old Formal Specs From The Gate

**Files:**
- Modify: `docs/testing/conversation-session-e2e-coverage-matrix.md`
- Move or rewrite: `packages/desktop/test/e2e/conversation-session/conversation-session-*.test.ts`
- Modify: `packages/desktop/test/e2e/conversation-session/manual-review/pending/*` as needed

**Interfaces:**
- Consumes: the 28-row P0 triage matrix above.
- Produces: zero default formal specs that precisely import old `helpers/conversation-session.js` or call `prepareConversationE2E()`; root/composer/message/queue/action state comes from the V4 helper.

- [x] **Step 1: Generate the old formal list**

```bash
rg -l 'prepareConversationE2E\s*\(' packages/desktop/test/e2e/conversation-session -g '*.test.ts' -g '!**/manual-review/**'
```

- [x] **Step 2: Move the 32 legacy formal specs without rewriting assertions**

The 2026-07-11 execution ruling chose one action for the complete mechanical set: move all 32
specs that call `prepareConversationE2E()` to `manual-review/pending` unchanged. Preserve
`conversation-session-fork-merged-assistant.test.ts` as formal. Keep
`conversation-session-v4-load-older.test.ts` formal and replace its lone legacy
`selectTaskById` import with `selectV4TaskById` from the V4 helper.

- [x] **Step 3: Run the gate hygiene check**

```bash
rg -n "from ['\"][^'\"]*helpers/conversation-session\\.js['\"]" packages/desktop/test/e2e/conversation-session -g '*.test.ts' -g '!**/manual-review/**'
rg -n 'prepareConversationE2E\s*\(' packages/desktop/test/e2e/conversation-session -g '*.test.ts' -g '!**/manual-review/**'
```

Expected output after this task: both commands have no matches. Do not use all `TID_CHAT_*`
as a guard: V4-compatible formal specs still safely reuse tool/history/toolbar/summary-panel
test ids and helper submodules.

## Task 3: Rewrite AskUserQuestion Interaction Cases

**Files:**
- Modify: `docs/conversation-session-case-catalog.md`
- Modify: `docs/testing/conversation-session-e2e-coverage-matrix.md`
- Create or modify: `packages/desktop/test/e2e/conversation-session/conversation-session-v4-ask-user-question*.test.ts`
- Modify: `packages/desktop/test/e2e/helpers/v4-conversation.ts`

**Interfaces:**
- Consumes: v4 interaction dialogs, custom input control, keyboard event dispatch, provider replay fixtures.
- Produces: v4 coverage for P0 rows 2 through 7.

- [ ] **Step 1: Add catalog rows or map old rows to existing rows**

Record single-question custom Enter, multi-question Enter, click submit, mixed mouse/keyboard, Escape return, arrow preselect, and Space/Enter option selection as accepted semantics.

- [ ] **Step 2: Add missing v4 helper selectors**

Expose helpers for dialog question index, custom input, option buttons, continue/submit button, and dialog close/return behavior.

- [ ] **Step 3: Write focused v4 specs**

Split into two files: one for custom answer persistence and one for keyboard navigation.

- [ ] **Step 4: Run focused replay**

```bash
pnpm --filter @spark/desktop exec wdio run wdio.conf.ts --spec packages/desktop/test/e2e/conversation-session/conversation-session-v4-ask-user-question*.test.ts
```

## Task 4: Split Background, Queue, Stop, And Goal Coverage

**Files:**
- Modify: `docs/conversation-session-case-catalog.md`
- Modify: `docs/testing/conversation-session-e2e-coverage-matrix.md`
- Create or modify: `packages/desktop/test/e2e/conversation-session/conversation-session-v4-background*.test.ts`
- Create or modify: `packages/desktop/test/e2e/conversation-session/conversation-session-v4-queue*.test.ts`
- Create or modify: `packages/desktop/test/e2e/conversation-session/conversation-session-v4-stop*.test.ts`
- Create or modify: `packages/desktop/test/e2e/conversation-session/conversation-session-v4-goal*.test.ts`

**Interfaces:**
- Consumes: v4 projection active work, queue state, stop state, goal state, desktop notification surface.
- Produces: smaller deterministic specs replacing `conversation-session-background.test.ts` and related pending queue/goal cases.

- [ ] **Step 1: Split the old monolith by state owner**

Use projection/native tests for pure state transitions and WDIO only for visible UI behavior.

- [ ] **Step 2: Preserve delivery boundaries**

Document for every migrated row whether it is desktop continuous only, web remote replayable only, or shared semantic coverage.

- [ ] **Step 3: Run focused specs**

```bash
pnpm --filter @spark/desktop exec wdio run wdio.conf.ts \
  --spec "packages/desktop/test/e2e/conversation-session/conversation-session-v4-background*.test.ts" \
  --spec "packages/desktop/test/e2e/conversation-session/conversation-session-v4-queue*.test.ts" \
  --spec "packages/desktop/test/e2e/conversation-session/conversation-session-v4-stop*.test.ts" \
  --spec "packages/desktop/test/e2e/conversation-session/conversation-session-v4-goal*.test.ts"
```

## Task 5: Rewrite Tool, Runtime, And Filesystem Cases

**Files:**
- Modify: `docs/conversation-session-case-catalog.md`
- Modify: `docs/testing/conversation-session-e2e-coverage-matrix.md`
- Create or modify: `packages/desktop/test/e2e/conversation-session/conversation-session-v4-tool*.test.ts`
- Create or modify: `packages/desktop/test/e2e/conversation-session/conversation-session-v4-bash*.test.ts`
- Create or modify: `packages/desktop/test/e2e/conversation-session/conversation-session-v4-webfetch.test.ts`
- Create or modify: `packages/desktop/test/e2e/conversation-session/conversation-session-v4-file-tools*.test.ts`

**Interfaces:**
- Consumes: v4 tool cards, provider replay, filesystem mode checks, `HttpClientPort`, timeout controls.
- Produces: v4 coverage for P0 rows 1, 9, 12, 22, 27, and 28.

- [ ] **Step 1: Add helper assertions for v4 tool cards**

Expose stable selectors for tool status, tool error text, sibling tool completion, and injected tool result text.

- [ ] **Step 2: Port filesystem-sensitive specs**

Assert actual file mode and content on disk in addition to visible v4 completion state.

- [ ] **Step 3: Run focused specs**

```bash
pnpm --filter @spark/desktop exec wdio run wdio.conf.ts \
  --spec "packages/desktop/test/e2e/conversation-session/conversation-session-v4-tool*.test.ts" \
  --spec "packages/desktop/test/e2e/conversation-session/conversation-session-v4-bash*.test.ts" \
  --spec "packages/desktop/test/e2e/conversation-session/conversation-session-v4-webfetch.test.ts" \
  --spec "packages/desktop/test/e2e/conversation-session/conversation-session-v4-file-tools*.test.ts"
```

## Task 6: Rewrite Provider, Model, And Subagent Cases

**Files:**
- Modify: `docs/conversation-session-case-catalog.md`
- Modify: `docs/testing/conversation-session-e2e-coverage-matrix.md`
- Create or modify: `packages/desktop/test/e2e/conversation-session/conversation-session-v4-model*.test.ts`
- Create or modify: `packages/desktop/test/e2e/conversation-session/conversation-session-v4-subagent*.test.ts`

**Interfaces:**
- Consumes: v4 composer model controls, provider registry, provider request capture, subagent parent/child interaction routing.
- Produces: v4 coverage for P0 rows 10, 15, 23, 24, and 25.

- [ ] **Step 1: Establish provider request fixtures**

Create one fixture per semantic row so model override, image strip, prompt assembly, and cold-start assertions do not share mutable state.

- [ ] **Step 2: Port visible delegation paths**

Use WDIO only for child AskUserQuestion and permission delegation because those are user-visible parent dialog behaviors.

- [ ] **Step 3: Run focused specs**

```bash
pnpm --filter @spark/desktop exec wdio run wdio.conf.ts \
  --spec "packages/desktop/test/e2e/conversation-session/conversation-session-v4-model*.test.ts" \
  --spec "packages/desktop/test/e2e/conversation-session/conversation-session-v4-subagent*.test.ts"
```

## Task 7: Rewrite Composer, Attachment, Markdown, Plan, Compact, Fork, And Title Cases

**Files:**
- Modify: `docs/conversation-session-case-catalog.md`
- Modify: `docs/testing/conversation-session-e2e-coverage-matrix.md`
- Create or modify: `packages/desktop/test/e2e/conversation-session/conversation-session-v4-composer*.test.ts`
- Create or modify: `packages/desktop/test/e2e/conversation-session/conversation-session-v4-attachment*.test.ts`
- Create or modify: `packages/desktop/test/e2e/conversation-session/conversation-session-v4-markdown*.test.ts`
- Create or modify: `packages/desktop/test/e2e/conversation-session/conversation-session-v4-plan*.test.ts`
- Create or modify: `packages/desktop/test/e2e/conversation-session/conversation-session-v4-compact*.test.ts`
- Create or modify: `packages/desktop/test/e2e/conversation-session/conversation-session-v4-fork*.test.ts`
- Create or modify: `packages/desktop/test/e2e/conversation-session/conversation-session-v4-title*.test.ts`

**Interfaces:**
- Consumes: v4 composer, attachment store, `MessageResponse`, plan approval dialog, compact command, fork command, title sidecar.
- Produces: v4 coverage for P0 rows 11, 13, 14, 16, 17, 18, 19, 20, 21, and 26.

- [ ] **Step 1: Resolve overlap with existing v4 specs**

Use the matrix to merge behavior already covered by `conversation-session-v4-composer-toolbar`, `conversation-session-v4-fork*`, `conversation-session-v4-compact*`, and `conversation-session-v4-permission*`.

- [ ] **Step 2: Keep `E10` visible as a failing probe until fixed**

Do not mark fork merged-assistant accepted/covered until the v4 spec passes with provider replay and handoff file evidence.

- [ ] **Step 3: Run focused specs**

```bash
pnpm --filter @spark/desktop exec wdio run wdio.conf.ts \
  --spec "packages/desktop/test/e2e/conversation-session/conversation-session-v4-composer*.test.ts" \
  --spec "packages/desktop/test/e2e/conversation-session/conversation-session-v4-attachment*.test.ts" \
  --spec "packages/desktop/test/e2e/conversation-session/conversation-session-v4-markdown*.test.ts" \
  --spec "packages/desktop/test/e2e/conversation-session/conversation-session-v4-plan*.test.ts" \
  --spec "packages/desktop/test/e2e/conversation-session/conversation-session-v4-compact*.test.ts" \
  --spec "packages/desktop/test/e2e/conversation-session/conversation-session-v4-fork*.test.ts" \
  --spec "packages/desktop/test/e2e/conversation-session/conversation-session-v4-title*.test.ts"
```

## Task 8: Promote And Verify

**Files:**
- Modify: `docs/testing/conversation-session-e2e-coverage-matrix.md`
- Modify: `docs/conversation-session-case-catalog.md`
- Modify: `packages/desktop/test/e2e/conversation-session/**`

**Interfaces:**
- Consumes: all migrated specs and fixtures.
- Produces: a clean formal gate and an explicit remaining manual-review queue.

- [ ] **Step 1: Run coverage audit**

```bash
pnpm audit:conversation-session-coverage
```

- [ ] **Step 2: Run typecheck and lint**

```bash
pnpm typecheck
pnpm lint
```

- [ ] **Step 3: Run focused E2E group**

```bash
pnpm --filter @spark/desktop exec wdio run wdio.conf.ts --spec "packages/desktop/test/e2e/conversation-session/conversation-session-v4-*.test.ts"
```

- [ ] **Step 4: Run Docker headless gate before broad promotion**

Use the existing desktop E2E Docker command documented in the repository. If the exact command has drifted, locate it with:

```bash
rg "docker.*e2e|wdio.*docker|conversation-session-v4" package.json packages docs scripts
```

- [ ] **Step 5: Commit migration**

```bash
git add docs/conversation-session-case-catalog.md docs/testing/conversation-session-e2e-coverage-matrix.md packages/desktop/test/e2e/conversation-session
git commit -m "test(e2e): migrate conversation session cases to v4"
```
