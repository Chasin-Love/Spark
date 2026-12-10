# Todo122: preserve and show the concrete reason a Subagent model selection fails

> Status: implemented after this round's authorization 2026-09-11 with a partial review done; 84 Core tests and two browser detail/copy cases passed, full-batch final acceptance still pending. The unconfirmed launch-site root cause stays out of this item's fix scope.

## This round's implementation and evidence

- Only the selection error construction changed: six public reasons enter the existing `context.reason`, and a short bilingual note also enters the message, tolerating background paths that keep only the message. The original selection is only labeled as selection; the effective identity comes only from the resolution result, never masquerading as the executed model. Parsing, inheritance, override, persistence, permissions and scheduling were not changed.
- The seven new assertions were confirmed failing at the right Core Vitest entry before implementing. The six reasons were verified through the real public projection/tool result/parent model content; real foreground and background runners fail before launch keeping the reason, sending no model request. 84 tests across five files passed.
- Real ToolLayout detail and copy passed in the 390 Chinese light and 1200 English dark browser cases, the copy containing the stable reason and full identity. The fixture's tool errors are test-injected, not cross-process real-device failures; real phone shared-host/Electron untested. Screenshots keep the three-line truncation while copy keeps the full text; Linux missing Chinese glyphs does not count as font visual acceptance.
- Core typecheck, changed-file lint and architecture check passed. Core full lint still has pre-existing overlong-file errors, not expanded for this. Review confirmed both consumers, the public error and the background message, no longer lose the reason, and no Key/Header/full config is written.

## Confirmed problem

`resolveSubagentSelection` threw different failures uniformly as `Select an available model before starting a subagent`, the concrete reason placed only in `context.selectionIssue`. The public error projection reads fields like `code` and `reason` but not `selectionIssue`, so the concrete reason never reached tool results or UI detail; the parent model only saw a generic config error.

Offline calls to the real selection check and error projection confirmed that five reasons - account connection unavailable, Provider missing, model missing, tier missing, tier unsupported - all ended with the same message and `CONFIGURATION_ERROR`, no distinguishable detail. The raw CLI `tool.call.failed` file log still keeps `error.context.selectionIssue`, so it cannot be described as all logs losing it.

## Goals and implementation constraints

```text
The public selection resolution's actual failure reason
  → Subagent error construction
  → existing public error projection / tool result
  → parent model, desktop and phone remote-control error display
```

- Reuse the reason the public resolution already returned, never re-judging account, Provider, model or tier availability in the UI or error layer.
- Prefer aligning the existing error contract at Subagent error construction, e.g. the stable reason entering the existing `context.reason` and the necessary identity entering existing Provider／Model fields; avoid extending a dedicated error protocol for one tool or hardcoding Subagent in the generic error layer.
- The user can tell apart: no model selected, current account connection unavailable, Provider unavailable, model missing/unavailable, no thinking tier selected, thinking tier unsupported. User-facing copy covers Chinese and English; the stable reason serves machine judgment, never relying on parsing display copy.
- Foreground and background launch failures both keep the reason, and error detail plus copy content must not degrade back into the single line "select an available model first"; the parent model's tool result should also get the concrete reason, not just a UI change.
- Only facts already known at failure time supplement the context, distinguishing original from effective selection, never passing the original Provider off as the remapped execution Provider. No extra account query or model request, and no Key, Header, full config or session body is output.
- Failure conditions, effective selection resolution, inheritance and internal override priority are unchanged; no automatic tier backfill, no parent model fallback, no Provider replacement, no persisted data change.
- Update the matching spec before implementing, following the tool change chain requirements; add discriminating tests before changing code. Keep it a small fix, never redoing the whole error system.

## Acceptance and review

- [ ] Cover all the selection failure reasons above, checking the stable reason, readable info and necessary identity; normal explicit selection, inheritance and internal override behavior unchanged.
- [ ] Verify through the real public error projection and tool result chain, not only asserting the thrown Error.context; foreground／background both covered.
- [ ] UI interaction E2E verifies the failure notice, detail and copy content; covering desktop and phone remote control, bilingual, changing no existing live transport boundary. Unexecuted verification is honestly recorded, not closed on that basis.
- [ ] Confirm the raw logs still locate and leak no sensitive info; after failure no other model is secretly started and no selection is written back.
- [ ] Run related tests, typecheck and lint in one batch, and fully review this item's requirements before marking done.

## Site investigation background (not part of this fix)

Report conditions: new version, local workspace; the screenshot shows built-in general-purpose displaying GLM-5.3／highest, yet starting reports the error above. That machine's actual selection and `selectionIssue` at failure time were never captured, so the site root cause cannot be declared found.

Two unverified leads: an existing Runtime never read the later-saved Subagent config; a user／project same-named profile overrode the built-in profile the settings page shows, and the project config may still hold an unmigrated old Provider. If the Runtime was truly created after the save, the first does not explain the first failure. Neither is fixed here as a confirmed bug, and the config refresh strategy is not re-debated here.

The old version's implicit default tier going missing after migration is another conditional reproduction, but it cannot directly explain the current new version's screenshot showing "highest". This item does not incidentally design or implement a tier backfill migration.

## Code entry points

- `apps/spark-cli/packages/core/src/runtime/helpers/subagent-selection.ts`
- `apps/spark-cli/packages/core/src/errors/error-payload.ts`
- `apps/spark-cli/packages/core/src/tool/executor/errors.ts`
- `apps/spark-cli/packages/core/src/subagent/runner.ts`
- `apps/spark-cli/packages/adapters/src/logging/serialize.ts`
- `packages/ui/src/ToolCallBlocks/ToolLayout.tsx`
