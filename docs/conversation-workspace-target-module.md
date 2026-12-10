# Conversation workspace target resolution module

## Problem and fix scope

`resolveConversationWorkspaceTarget.ts` was added on 2026-09-13 to the unmanaged `ui` root module, triggering `unmanaged-new-file` and making `verify:pre-push` exit before the business unit tests.

Move the resolver into `packages/ui/src/conversation-workspace-target/`, register it as the managed module `conversation-workspace-target`, and fill in its contract, examples, and contract tests. The original Root call switches to the public entry. Architecture rules, date thresholds, and the baseline stay.

## Pre-implementation decisions

- Layering: the contract defines a minimal read-only tab view and operation ports; the app layer composes ports and never imports the Zustand store, Host, or platform implementations directly.
- Sole owners: the window tab store owns tabs; Registry / SourceManager own remote connections and Source attribution. The module holds no mutable state or persisted data.
- Single path: Root injects the existing `openRemoteConversation`, Source query, and local directory resolution; no new open command or connection is introduced.
- Sequencing and failure: keep the current implementation, waiting for the remote open to finish before reading Source and the latest tabs; match the conversation tab by Source and return its path and identity. Unknown Source, missing tab, or port failure propagates the error upward, never falling back to local.
- Retries and concurrency: reuse the original open port's admission; no added lease, timeout, dedupe cache, or queue.

```mermaid
sequenceDiagram
  participant Root
  participant Resolver as Target resolver
  participant Owner as Existing store / Registry
  Root->>Resolver: current workspace + operation ports
  Resolver->>Owner: read current tab
  Resolver->>Owner: await openRemoteConversation
  Owner-->>Resolver: open complete
  Resolver->>Owner: re-read Source and tabs
  Resolver-->>Root: path + identity of the same Source
```

## Invariants and compatibility boundaries

An existing conversation tab returns itself directly; local projects keep local directory resolution. Local and remote with the same path, and different Sources, stay isolated by identity. The settings tab does not participate in workspace selection. The migration only changes module ownership and imports, touching no database, protocol, UI, theme, or copy; desktop continuous and mobile web-remote-replayable/shared-host paths keep the original route.

## Verification requirements

First switch the six existing real tab store regression cases to the public entry, confirm they fail while the new entry does not exist, then migrate the implementation. Contract tests add non-workspace tabs, port exceptions, and Source re-read after opening. Run the related unit tests, typecheck, lint, the architecture check over the default branch range, and the full `verify:pre-push`. This change has no interaction behavior change; check existing E2E coverage and list unrun environment verification separately.

## Follow-up gate: migration test expectation

After the architecture gate was lifted, the full unit test run found that `taskIndexRepoWorkspaceIdentity.test.ts`'s startup-barrier assertion expected only `0005_projects` and missed the registered `0006_default_workspace_tasks`. The test was fixed to verify both migrations sorted by ID and to verify the ledger is unchanged after reopening; the "do not re-import settings" assertion was kept. The fix touched no migration implementation, SQL, or checksum.

## Follow-up gate: project row default references

`reactStableReferences.test.ts` found that `ProjectNodeContent`'s `availability` and `additionalActions` defaults created new references on every render. The two read-only-consumed defaults were hoisted to module constants; the original project row rendering, menu, and action paths stay, with state owner, UI, default-online semantics, and action set unchanged. The original check failure was recorded first, then the reference check and existing project-row component tests were run.

## Follow-up gate: settings ordering and archive test timing

- The project repository already returns projects with "newest first within the same Host", and the settings compatibility projection follows that order. `workspace-settings/contract.test.ts`'s duplicate-root dedupe expectation was updated to `/shared`, `/local`, keeping all assertions that deleted items do not resurrect.
- `projectAutoArchiveSelection.test.ts` originally waited for the second refresh before releasing the first; `docs/task-first-submit-visibility.md` now specifies that overlapping refreshes share a flight, so the test deadlocked itself. The late-response scenario was changed to a service switch: the new service's tree is accepted first, then the old service's archive result is released, verifying the old response neither clears tasks nor overwrites the new tree; refresh and archive implementations are unchanged.

```text
Old test: read A in flight → await refresh (reuses A) → release A (never arrives)
Fix: old service's A in flight → switch service → accept new tree → release A → old result rejected
```

## Verification record (2026-09-16)

- Resolver module, real tab store, existing local directory hook: 3 files / 10 cases passed; with types stripped, the resolve function's results matched the original implementation with the existing workspace kind guard inlined.
- Migration startup barrier and project-storage contract passed; React reference check, project-row online/offline component interaction, and download tests: 3 files / 11 cases passed.
- Final typecheck and changed-file format check passed; lint kept 47 pre-existing warnings, 0 errors; the architecture check over the default origin/staging range showed 0 violations with no baseline adjustment.
- The first full run exposed the migration assertion and default-reference issues before the fixes, plus settings-write/download timing failures; the two timing cases each passed on rerun without changing their production implementation or test timeouts. The old run was stopped and final full results are recorded separately.
- The second full run took 504 seconds: 1,785 files / 15,522 cases passed, 2 files / 14 cases skipped, with only the settings ordering and old archive timing failing. After fixing those two test files, they ran together with the first-pass regression at 3 files / 10 cases passed. This distinguishes the full run from the post-fix targeted verification; an actual push still runs the full hook.
- `conversation-session-ssh-remote-project-conversation-scope.test.ts`'s CWP13/CWP15 were checked and the cases remain manual-review/pending. This round did not rerun real SSH, mobile shared-host, or Windows/Linux GUI, and historical E2E is not used as evidence for the current commit.
