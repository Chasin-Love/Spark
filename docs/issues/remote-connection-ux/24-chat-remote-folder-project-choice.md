# 24: Explicit choice when one directory maps to several projects

Status: done

**Parent:** [#21 — 聊天连接后必选远程文件夹并进入项目 (After chat connects, a remote folder is required and a project is entered)](21-chat-settings-round-trip.md)

**What to build:** after the user connects to a remote from chat and confirms the folder, if that directory maps to several existing projects, they see those projects and explicitly pick one. On completion they land in a new task draft of the chosen project, and the first message uses its original identity and directory; canceling the whole flow restores the original chat target.

**Blocked by:**

- [#23 — 选文件夹并进入唯一匹配的已有项目 (Pick a folder and enter the single matching existing project)](23-chat-remote-folder-existing-project.md): provides the real chat entry, remote directory confirmation, project entry and send/cancel constraints.

**Spec coverage:** RDUX21-06; the multi-project branches of RDUX21-09, RDUX21-11-12, RDUX21-14, RDUX21-16. RDUX21-22-24 are verified along this ticket's path.

```mermaid
flowchart TD
    A[user confirms remote directory] --> B[exact directory on this device matches several projects]
    B --> C[user explicitly picks a project]
    C --> D[re-verify project and device identity]
    D --> E[enter the chosen project's new draft; manual send allowed]
    C -->|cancel the whole flow| F[restore original chat target]
    D -->|project stale or device disconnected| G[show error; stay unsendable]
```

## Acceptance criteria

- [x] Uses the same chat connect and directory pick flow as #23; only after the user confirms the directory are matching existing, undeleted projects shown by real target device and exact root.
- [x] Several projects on the same device and directory keep distinct identities, candidates show distinguishable info, and selection uses real project IDs; nothing is auto-picked, merged or created by name, recency, list order or same path.
- [x] After the user picks, the request, Host membership, project and directory are re-verified as still valid, then the shared register and prepare path enters that project's new task draft. Project ID, historical tasks and their ownership stay unchanged, and the actual first message goes to the chosen remote project.
- [x] While no project is picked or the workspace is not ready, buttons and keyboard cannot send to the original target; completion never auto-submits. Double-click selection and duplicate responses cannot register, open or send twice.
- [x] Canceling, closing or pressing Escape at the top-level project selection undoes the whole remote switch, restoring the still-valid original chat target and draft with its ownership shown; nested levels follow the original close rules first, never mis-submitting.
- [x] Project read failure, a deleted/changed candidate, stale directory, membership removal or device disconnect shows an error and allows re-reading/re-picking or canceling; another candidate is never auto-picked, and a failure is not treated as zero items to create from.
- [x] After the user cancels, switches drafts, changes device or starts a new request, the old list and old selection results cannot navigate, override the new target or clean up other tasks' connections.
- [x] Same-path or same-name projects on two devices and parent/child directory projects never mix into the matching candidates; existing projects on a read-only old remote stay selectable within current capability and cannot trigger an illegal create.
- [x] Added E2E for the "two projects in one directory" case from the real chat menu, picking different projects and checking original project and historical task identities; covers cancel and stale candidates. Tests were written first, then this branch was implemented.
- [x] This ticket finished list long names, keyboard, focus, Chinese/English, dark/light themes and narrow-window verification; the shared UI respects the existing Web/phone gates, with evidence recorded per actual remote type and platform.

## Verification

- Reuse the existing remote project selection candidate's two-project data and task history, wired to the new chat entry; verify results with actual projects, tasks and run directories, not only list rows or call counts.
- Hard-to-control timing like a late list or membership generation change after selection uses the existing UI/service ports; compare entry counts and shared connection availability before and after cancel.
- Finish typecheck, lint, architecture gates, affected unit tests, this ticket's Desktop E2E and applicable shared UI regressions; keep the case/coverage matrix consistent. Unrun environments are not recorded as passing, and candidates are not auto-promoted.

## Scope and handoff

- Only extends #23's multi-match branch, without changing zero-match creation, global project uniqueness or the storage rules for several projects in one directory.
- Does not depend on #25 or #26; if background restore already joins the shared directory flow, it naturally uses the same project selection result, with no second background picker maintained.
- Cross-device draft/attachment migration and conflict handling are out of scope. The parent Issue is not modified or closed; only this ticket's completion evidence is recorded.

## Implementation and evidence — 2026-10-14

- After the directory is confirmed, multi-item candidates show only that Host's exact single-root, undeleted projects; names and real project IDs are both visible, and keyboard focus enters the candidate list. The shared `enterProject` membership, directory, project re-verification and workspace prepare are reused, with no separate register or navigation path built.
- Project selection uses a synchronous in-flight lock. Read or prepare failure keeps sending disabled; even when a re-read leaves one item, an explicit pick is still required, and the remaining project cannot replace the user's original choice. Re-picking a directory and top-level cancel keep the existing owner and resource ownership.
- TDD: the first `chatRemoteFolderChoice.test.ts` test failed on the original implementation for lack of multi-project candidates; after implementation 9 UI/service port tests pass. Coverage: same-name ID distinction, double-click, candidate deleted/root changed/offline, cancel/stale request/membership generation change, exact Host and root, read-only capability, re-read not auto-changing the pick, and focus.
- Desktop E2E GREEN: `desktop-e2e-20261014053401905-p70011-e4130be481e13bf0`, candidate `conversation-session-chat-remote-project-choice.test.ts` 1/1 passed. The real chat menu joins SSH, picking two projects in the same directory and sending first messages to each; each task, project, Host, cwd and workspace identity checked, existing task ownership kept, nothing registered twice. Actual project names follow the service's existing disambiguation rules; fully same-named candidates are verified by UI port tests.
- The same E2E verifies parent/child directory and soft-deleted projects never mix in, the original draft stays unsendable, Escape restores, deleting a project before selection shows an error, and Chinese/English x dark/light themes x 480px and 1440px desktop. `choice-identities.json` stores the identity results, and representative screenshots were reviewed. The first environment attempt failed because a concurrent typecheck overwrote build output and the exclusive fixture's old Source data was inconsistent; it reran after a sequential rebuild and test data reset. The test explicitly expands the sidebar per the existing narrow-window sidebar rules.
- Required checks: root `pnpm typecheck`, `typecheck:e2e`, lint (209 pre-existing warnings, 0 errors), architecture gates (0 violations), fixture check, format and diff self-check all passed. `pnpm test:unit:affected --base 833e6dcb4b` officially selected 608/2616 files, 6850 passed, 1 pre-existing skip; the full unit suite was not run.
- Real-device scope is macOS Desktop → Linux arm64 SSH; Docker only serves as the SSH fixture, not standing for Docker transport. Windows/Linux Desktop, WSL, Docker transport and a physical phone were not run; the shared UI shell capability gates are covered by affected regressions, and the integrated phone chain evidence is recorded by the parent task. Candidates stay pending, not auto-promoted or added to container CI.
