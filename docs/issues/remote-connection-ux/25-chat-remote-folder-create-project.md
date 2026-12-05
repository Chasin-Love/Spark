# 25: Create and enter when no project matches

Status: done

**Parent:** [#21 — 聊天连接后必选远程文件夹并进入项目 (after chat connects, a remote folder must be picked and the project entered)](21-chat-settings-round-trip.md)

**What to build:** after the user connects to a remote from chat and confirms a folder with no existing matching project, use the folder name as the default project name, following the existing create/restore and directory confirmation flows. After saving the project, registering the entry, and preparing the workspace, enter that project's new task draft; on failure the user can retry or cancel, with no duplicate creation and nothing sent locally.

**Blocked by:**

- [#23 — 选文件夹并进入唯一匹配的已有项目 (pick a folder and enter the single matching existing project)](23-chat-remote-folder-existing-project.md): provides the directory confirmation, authoritative match result, valid operation attribution, and the full path into the target project.

**Spec coverage:** RDUX21-07, RDUX21-17, RDUX21-21; the create/restore branches of RDUX21-08, RDUX21-10–12, RDUX21-14, RDUX21-16. RDUX21-22–24 are verified along this ticket's path.

```mermaid
flowchart TD
    A[user confirms the directory; authoritative read finds zero existing matches] --> B[default folder name and remote single directory]
    B --> C[follow the existing restore choice and directory confirmation]
    C --> D[remote saves the project]
    D --> E[register the local entry]
    E --> F[prepare and enter the project's new draft]
    F --> G[user sends manually]
    E -->|registration failed| H[keep the created project ID]
    H -->|retry registration| E
    C -->|cancel current confirmation| B
```

## Acceptance criteria

- [x] The create branch is entered only when the user has confirmed the directory, the target device's authoritative project read succeeded, and existing non-deleted project matches are zero; a read failure, stale directory, or identity change must not be treated as zero matches.
- [x] The default name is the selected folder's name, and the target device plus the single fixed root come from this confirmation; the user is not asked to re-enter the same directory, and no local or newly generated substitute directory is used.
- [x] Reuse the existing shared project creation and directory confirmation; picking a folder does not mean trusting the directory. When a deleted project is hit, follow the restore-or-create-new choice; restore uses the original project ID and never silently restores or overwrites another project.
- [x] The confirmation stage shows and saves consistent device, directory, name, and restore target. A nested directory confirmation's cancel/close/Escape returns to the current flow and keeps the selection, without submitting or leaking into the chat send; a top-level cancel still undoes the whole remote switch and restores the original target.
- [x] After save and registration succeed, deliver the actual project ID, Host, and root, prepare the target workspace, and enter the project's new task draft; merely adding a sidebar entry is not completion. The first manual send actually uses this remote project, and the old target receives no messages.
- [x] Button and keyboard send constraints hold throughout creation, registration, and preparation; completion never auto-sends. Repeated confirmation or double-clicking must not create the project, register the entry, or start a chat twice.
- [x] When connecting from chat again with the same directory, the existing project is reused through #23's match path, and no same-directory project is created for a repeated connection; the generic save interface is not changed into global per-directory dedup.
- [x] When the directory has no permission, is deleted during confirmation, the device disconnects, or saving fails, the original error is shown with a retryable choice kept; no substitute directory or ghost entry is generated, and canceling keeps the original chat draft and shared device connection.
- [x] When the remote returned save success but local registration failed, the returned project ID is kept; retry only registers the created result, never recreating or re-asking for this round's completed directory confirmation. A successfully saved project is never auto-deleted on close.
- [x] After the original request is canceled, replaced, hidden, or unmounted, or Host membership lapses, late query, confirmation, save, and registration results do not navigate, overwrite the new target, or continue stale writes; only this attribution's resources are handled.
- [x] When an old remote only has project-read capability, the existing creation limit is shown; this entry cannot bypass the capability check. Other explicit same-directory creation entries, project identity, and the historical task contract are unchanged.
- [x] E2E for zero-match creation and remote first-send from the real chat entry was added test-first; it also covers shared restore/directory confirmation, save failure, and registration retry. It verifies the real project count, ID, single root, and first-message attribution.
- [x] This ticket completed language, theme, long-path, narrow-window, focus, and keyboard verification of the creation confirmation; results are recorded per actual platform and SSH/WSL/Docker environment, keeping the Web/phone capability gates.

## Verification

- The main path reuses the chat entry E2E and shared project directory confirmation capability; soft-delete restore and read-only compatibility follow the project service contract tests.
- Save-success/register-failure is constructed through existing service ports, proving a retry still targets the same project; the problem is not bypassed with new test-only APIs or infinite network retries.
- A successful switch uses an empty draft; the original text/attachments are only verified as preserved on cancel and failure, with no cross-device migration added in this ticket.
- Type checks, lint, architecture gates, affected unit tests, this ticket's Desktop E2E, and applicable shared UI regressions are done, with cases and run evidence synced. Missing platforms are recorded explicitly, old PASSes are not inherited, and candidates do not automatically gain CI admission.

## Scope and handoff

- No dependency on #24 or #26; #23's shared completion, send, and cancel constraints are reused. The real project result is shared with the multi-match branch, and global project identity is not rewritten per directory.
- No new permanent directory trust, Hook authorization, database migration, distributed directory uniqueness, draft migration, or global network retry mechanism.
- The parent Issue is not modified or closed; this ticket only records the zero-match create/restore path's implementation and verification.

## Implementation decisions

- `ChatRemoteFolderSelection` holds the confirmed Host/directory and the valid request; zero matches go to the shared `ProjectEditor`. The form pins this directory and shows the default folder name; the trust confirmation shows this name, and restore shows the confirmed restored project name, with no new creation owner added.
- `ProjectEditor` keeps the restore choice, trust confirmation, in-flight mutual exclusion, and the created-result cache. Before saving it re-verifies the request, Host membership, directory, and remote capability; after saving it registers, prepares, and enters the draft through the existing `enterProject`. A registration failure retries the same ID.
- Port tests use the existing project service and remote entry service; the real Desktop candidate verifies creation and first-send from the chat connection entry, staying pending.

## Verification evidence

- Zero-match UI/service-port red lights came first, then the shared creation; late-query invalidation and restore-name display each keep red/green regressions. The 11 cases of `chatRemoteFolderCreation.test.ts` cover fixed Host/root, explicit trust, restore-or-create-new, save failure, permission failure, repeated confirmation, read-only capability, registration retry, and stale results.
- Root `typecheck`, Desktop `typecheck:e2e`, lint (0 errors, 209 pre-existing warnings), and the architecture gate (0 violations) passed. Affected from this task's baseline: 608 files, 6852 passed, 1 pre-existing skip. After #24 merged, directory dispatch and shared confirmation passed in 4 files, 47 tests.
- The new candidate manifest and provider fixture checks passed; the candidate stays in `manual-review/pending`, not auto-promoted or admitted into CI.
- The first real SSH run `desktop-e2e-20261014051020488-p50885-83b993467e37b894` was judged failed by an existing wait helper during the install-update stage and never reached the create branch; that run counts as neither a create red light nor passing evidence.

- The macOS Desktop → Linux arm64 SSH create candidate passed 1/1: `desktop-e2e-20261014055401059-p80988-2f9ef70df764ec75`. It checked the zero-match default folder name, single fixed root, trust Escape not saving, the real remote first-send's Host/project/task/cwd, the original local receiving no message, reconnection reusing the same project with only one entry, and cancel preserving the remote draft.
- After #24 and #26 merged, directory dispatch, background attribution, and shared confirmation passed in 4 files, 52 tests, and the root type check passed again. The English light 1440px and Chinese dark 480px trust-confirmation screenshots were reviewed: name, device, long path, and buttons are readable with no clipping; a narrow desktop window does not count as phone evidence.
- This ticket did not execute Windows/WSL, the Docker transport create branch, or a physical phone; the plain Web/phone remote-connection capability gates follow the shell layer, with affected UI regressions. This round changes no shared-host or continuous/replayable contract and does not record unrun platforms as PASS.
