# Memory Dual-Branch Convergence Implementation Plan

## 1. Current Goal and the Sole Authority

- Applicable request shape: Anthropic Messages + `mid-conversation-system-2026-04-07`
- Acceptance target: the final provider request body

The behavior authority order is fixed: Memory spec → semantic fixtures → production generator/adapter/E2E. Old captures, historical
Phase records and intermediate Context objects no longer define current behavior; historical execution evidence is kept by Git, and this file does not maintain a second active
contract.

Three behaviors share the same retrieval branch switch: Main pointer, AutoMem index filtering, Selector startup.

| branch                  | Main pointer | `MEMORY.md` index | Selector | `relevant_memory` |
| ----------------------- | ------------ | ----------------- | -------- | ----------------- |
| `default-index` (current) | Yes          | Loaded            | Not started | Not injected   |
| `semantic-recall`       | No           | Not read          | Started     | Injected after tool batch |

```text
PROJECT_MEMORY_SEMANTIC_RECALL_ENABLED = false
                       |
                       v
        resolveProjectMemoryRetrievalBranch()
                       |
          +------------+-------------+
          |                          |
   default-index              semantic-recall
   pointer + index            selector + recall
   no selector                no pointer/index
```

Extraction, Dream handler, foreground writes, Custom Agent Memory, the Settings master switch and
Desktop/mobile/protocol boundaries do not take part in this retrieval branch.

Fixed flow for each Phase:

- [ ] Re-read the spec and related implementation first.
- [ ] Add a failing test or provider-visible fixture first.
- [ ] Implement only the behavior frozen for this Phase.
- [ ] Run focused tests, typecheck/lint and a scope self-review.
- [ ] Update this file's checklist and verification evidence.
- [ ] Make no commit throughout.

## 2. Phase 0: Converge the Spec and Acceptance Authority

- [x] Register the dual-branch matrix and the branch switch shared by three places in the Memory spec.
- [x] State that the two groups of provider-visible behavior are mutually exclusive, with the current active branch being `default-index`.
- [x] State that no config, runtime preference, protocol, environment variable or test setter is added.
- [x] Update the MEM01/MEM07 catalog and coverage matrix; WDIO covers only the current default active path.
- [x] Annotate fixture metadata as `default-index | semantic-recall | both`.
- [x] Name the Main prompt fixtures semantically as two copies, default and semantic.

## 3. Phase 1: Sole Branch Authority and Three-Place Wiring

- [x] Replace `semantic-recall.ts`, which expresses only one-sided semantics, with `project-memory-retrieval-branch.ts`.
- [x] The raw `PROJECT_MEMORY_SEMANTIC_RECALL_ENABLED=false` is defined only once, in that module.
- [x] Add a pure `resolveProjectMemoryRetrievalBranch(boolean)`, mapping to
      `default-index | semantic-recall`。
- [x] Other production code only consumes the derived `ACTIVE_PROJECT_MEMORY_RETRIEVAL_BRANCH`.
- [x] Main prompt: default has the pointer, semantic has none, and the rest of the text is identical.
- [x] Main index: only default reads, projects and seeds read-state; semantic skips before file I/O.
- [x] Recall lifecycle: only semantic starts/consumes; default does not scan, send requests or inject.
- [x] compact/resume/context refresh keep the existing session initialization semantics, with no new branch state.

Exit criteria: changing the sole boolean switches the three production behaviors, and there is no path where the pointer/index and Selector/Recall are both
enabled.

## 4. Phase 2: Dual-Branch Fixtures, Unit Tests and Trajectory

- [x] Add the exact fixtures `main-memory-default-index.md` and `main-memory-semantic-recall.md`.
- [x] Keep the `main-memory-index.md`, selector request and recalled-memory MCS fixtures.
- [x] The resolver table-driven tests cover `false -> default-index` and `true -> semantic-recall`.
- [x] Prompt tests cover both branches verbatim and prove they differ only in the pointer segment.
- [x] Index tests prove the semantic branch does not call `readTextFile`, does not project, and does not seed read-state.
- [x] Recall tests prove default start/consume is a no-op; semantic goes through a real selector prefetch and a full tool
      batch, then injects `relevant_memory` only once.
- [x] provider-body tests freeze the two Main bodies, the Selector request and Recall MCS, and reject mixed combinations.
- [x] The headless CLI scripted provider recognizes both branch contracts; the current build runs the default trajectory.
- [x] Do not copy a second WDIO, and add no product test entry.

## 5. Phase 3: End-to-End Verification and Scope Close-Out

- [x] Core retrieval/context/recall focused tests。
- [x] Adapter Memory/MCS final wire tests。
- [x] Headless CLI Memory trajectory E2E。
- [x] MEM08 fixture contract and real Electron WDIO default replay.
- [x] `pnpm typecheck`、`pnpm lint`、`git diff --check`。
- [x] `rg` audit that the raw boolean is defined only once and all callers only consume the derived branch.
- [x] Audit staged, unstaged and untracked diffs, with no unplanned config, protocol, UI, Dream trigger, retry, fallback,
      observer, repository or persistent task.
- [x] Update verification commands, results and residual risks; keep the changes uncommitted.

## 6. Explicit Non-Goals

This change does not modify:

- The session-scoped lifecycle of the app-global `memoryEnabled`.
- `features.memory`, `memory.use`, root, permissions or the file protocol.
- Extraction snapshot/scheduler、Dream handler、Custom Agent Memory。
- Desktop/mobile/relay protocol and UI.
- `/dream` or any Memory management entry.
- The Read tool, secret/PII scanner, foreground observer.
- timeout, retry, keyword fallback, Repository, job DB or persistent cursor.
- Dynamic system prompt differences under other request shapes.

## 7. Verification Evidence of This Round

- Core：5 files / 71 tests passed。
- Adapter：2 files / 7 tests passed。
- Headless `default-index`: 7 Main, 0 Selector, 5 Extraction, 2 Custom Agent; the request and index
  fixture mutual-exclusion assertions passed.
- Headless temporary single-point switch to `semantic-recall`: 8 Main, 2 Selector, 5 Extraction, 2 Custom Agent,
  including existing-fact Recall and Extraction-fact cross-session Recall; after verification the constant was restored to `false`.
- Electron WDIO: `conversation-session-memory.test.ts` 1 passing, covering the current default active path,
  Extraction, Custom Agent and the Settings disabled gate.
- Whole-repo `pnpm typecheck` passed; whole-repo `pnpm lint` passed (0 errors, 52 existing warnings);
  `git diff --check` passed.
- The scope audit confirmed this round added no config, environment variable, Settings, protocol, UI, Dream trigger, retry, fallback,
  observer, Repository or persistent state; the current constant stays `false`, and all changes stay uncommitted.
