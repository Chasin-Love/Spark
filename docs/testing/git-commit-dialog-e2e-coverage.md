# Git Commit Dialog E2E Coverage

Updated: 2026-07-07

## Feature Summary

This round consolidated the top Git write actions into a single "Commit or push" primary entry and turned the commit dialog into a compact, keyboard-first manual commit flow: auto-generating the commit message only fills the input box; commit / commit-and-push / push are triggered manually by the user in the bottom Command action area.

## UI Operation Inventory

| ID | UI action | Expected behavior | Evidence layer |
| --- | --- | --- | --- |
| GCD01 | Click the top Git "Commit or push" primary button | A dirty repo opens the commit dialog; the three-dot dropdown no longer appears to the button's right | DOM / dialog |
| GCD02 | Open the commit dialog | Shows the standard overlay; the dialog width is the compact `max-w-md`; the top shows the current branch and `+/-` stats | DOM / layout |
| GCD03 | Dialog content finishes loading | The commit-message input autofocuses | activeElement |
| GCD04 | Click the current branch at the top | Expands the switchable branch list; the commit dialog shows no branch footer actions | DOM / branch list |
| GCD05 | Type a commit message manually | The input keeps focus and its content | DOM value |
| GCD06 | Click the Sparkles generate button at bottom right | Only generates and fills the commit message; does not auto-commit | service / DOM value |
| GCD07 | Toggle "Include unstaged changes" | The checkbox uses shadcn style; the switch affects the file count and the subsequent stage/commit scope | DOM / service payload |
| GCD08 | Press ArrowDown / ArrowUp with the commit-message input focused | The selected action in the Command below cycles among "Commit / Commit and push / Push" | DOM selected state |
| GCD09 | Press ArrowDown / ArrowUp with the bottom Command focused | Also cycles the selected action; no checkmark is shown, only the selected item's shortcut badge | DOM selected state |
| GCD10 | Press the primary shortcut + Enter | Command+Enter on macOS, Ctrl+Enter on Windows/Linux; triggers the currently selected action | keyboard / service call |
| GCD11 | Choose "Commit" | Must commit manually; only if the input is empty does it first generate a Conventional Commit message and then commit | service call / git state |
| GCD12 | Choose "Commit and push" | Immediately pushes the current branch after a successful commit | service call / git state |
| GCD13 | Click the primary button in a clean, ahead repo | The primary button becomes the push path and opens the push dialog | DOM / service call |

## Pruning Decisions

| Candidate | Decision | Reason |
| --- | --- | --- |
| GCD01/GCD02/GCD03/GCD04/GCD05/GCD07/GCD08/GCD09 | accepted | Pure UI / local Git state can be constructed deterministically; no provider request or remote needed |
| GCD06 | planned | Needs case-local provider replay or manual capture; must not be mixed into pure-UI cases |
| GCD10 | planned | Needs platform shortcut mapping and action-trigger verification; best done as a standalone no-push commit service assertion |
| GCD11 | planned | Changes Git history; should build a disposable repo separately and assert commit message / staged paths |
| GCD12/GCD13 | planned | Needs a remote/upstream fixture; must not be mixed with the commit dialog's basic UI |

## E2E Case Plan

| Case | Path | Status | Setup | Action | Assert |
| --- | --- | --- | --- | --- | --- |
| GCD-UI-01 | `packages/desktop/test/e2e/git/commit/git-commit-dialog-ui-flow.test.ts` | formal | Before WDIO starts, initialize the default workspace as a Git repo with staged, unstaged, and a second local branch | Open the commit dialog, type a commit message, toggle the checkbox, cycle the Command with arrow keys, expand the branch list | Dialog overlay exists, input autofocuses, button / checkbox / Command / branch list states match expectations |
| GCD-GEN-01 | TBD | planned | case-local provider replay + dirty repo | Click Sparkles to generate | The input is filled with a Conventional Commit message; no commit triggered |
| GCD-COMMIT-01 | TBD | planned | disposable repo + no remote | Type a message manually, Cmd/Ctrl+Enter triggers "Commit" | Git history gains a commit; only files in the current scope are staged |
| GCD-PUSH-01 | TBD | planned | disposable bare remote + ahead branch | Click the primary button on a clean ahead repo | Opens the push dialog and executes push / set-upstream |

## Handoff Notes

- An `e2e:promote` dry-run confirmed the current script only supports `conversation-session`; the Git domain was manually moved to the formal case root this time under equivalent promotion rules. The promote tool can later be extended to the `git` domain.
- The current `e2e:fixture:check` only supports the `conversation-session` formal directory; `GCD-UI-01` does not depend on a provider fixture, and formal verification is the WDIO single spec.
- `GCD-UI-01`'s stability contract is `providerRequestPolicy=none`: no generate, commit, or push clicks.
- Later generate / commit / push cases need case-local fixtures so model requests, Git-history side effects, and remote pushes do not contaminate each other.

## Dialog corner-radius migration (2026-09-04)

Per [DESIGN.md's dialog corner-radius rules](../../DESIGN.md#dialogs), regular Dialog shells unify on `2xl`, cleaning up business `xl` / `3xl` overrides; the chat attachment preview, feedback screenshot preview, and CUA screenshot preview explicitly keep `xl`. Dialog internal containers and controls are not adjusted this round.

GCD-UI-01 gains an assertion that the commit dialog's computed corner radius is 16px. The shared default, business overrides, and the three preview exceptions are covered by unit tests. Desktop and mobile Web reuse the same component, with no process, state-sync, or restore semantics changes; cross-platform and mobile standalone visual verification must be recorded separately.

### This round's verification results

- The new corner-radius test failed before the change; after the change the related unit tests pass (34 in the first round, then 18 in that test group after adding a chat-area lookup branch).
- `pnpm typecheck`, `pnpm --filter @spark/desktop typecheck:e2e`, and `pnpm lint` pass; lint shows 41 pre-existing warnings and 0 errors.
- macOS Electron GCD-UI-01: 1/1 passed, including the computed 16px corner-radius assertion; run ID: `desktop-e2e-20260904080854303-p50838-b01f152a8e3d50f0`.
- The three preview entries keeping xl are verified by unit tests; each preview UI was not run individually. Mobile Web, Windows, and Linux have not had standalone visual verification yet.
