# Local Projects Use the System Multi-Directory Picker

## Behavior and ownership

The "添加文件夹" action when creating or editing a local project on desktop uses the operating system's native directory picker, allowing multiple directories in one selection. It reuses the platform interface's native dialog capability, adding the optional `IPlatformService.selectDirectories(): Promise<string[]>`; Electron main uses `openDirectory`, `createDirectory`, `multiSelections`, returns all paths, and returns an empty array on cancel. The old `selectDirectory` single-select contract is unchanged.

ProjectEditor remains the sole draft owner of name, roots and primary; multi-select results are appended in returned order and deduped. When the original roots are empty, the first directory becomes the primary, otherwise the existing primary is kept. The selection action creates no project, opens no workspace and starts no Agent; only an explicit save calls the original `saveProject`.

```text
Desktop + local Host → platform selectDirectories → preload IPC → main native multi-select
                                                         ↓ all paths / []
                                                ProjectEditor draft
                                                         ↓ explicit save
                                                   Host saveProject
Remote / Web / phone → original projectService.readDirectory(hostId) → same draft
```

## Boundaries and failure semantics

- The system picker is used only when `hostId` is unspecified or `local` and the platform provides `selectDirectories`; the decision does not depend on the current tab/cwd. Remote projects keep browsing their owning Host; Web/phone does not offer this capability and cannot pick a directory on the browser's device as a Host root.
- While a native selection is in flight, edit, save, delete and close are disabled, so the async return never interleaves with draft edits; one more merge runs after the selection completes. A result arriving after the component unmounted must not trigger persistence or reopen the editor.
- Cancel never modifies the draft; a call failure shows the original error area, keeps the draft and allows retry, with no automatic switch to another selection method.
- Directory selection changes no Host organization state, workspaceIdentity, owner/lease, desktop continuous or phone replayable semantics; there is no database/CLI protocol migration.
- Light and dark themes follow the original editor, and the system dialog is rendered by the OS; macOS, Windows and Linux share the Electron native directory options.

## Acceptance cases (accepted / pending)

| Case  | Action and assertions                                                                                                     |
| ----- | --------------------------------------------------------------------------------------------------------------------------- |
| NDP01 | Click add on desktop local, pick two real directories in one selection; native params include multi-select, no in-app directory browser appears; after save, re-editing still shows both directories |
| NDP02 | Appending a multi-select result containing an existing directory appends only the new ones and keeps the original primary; canceling the selection changes nothing; canceling the edit saves nothing |
| NDP03 | Save/close are blocked while a native selection is in flight; after a failure the draft is kept and retry works; a remote Host uses Host browsing even when it has native capability; Web/phone without native capability can still browse |
| NDP04 | The original single-select still returns one path or null; multi-select cancel returns []; the editor works in light and dark |

Electron interaction case: `packages/desktop/test/e2e/workspace/projects/project-native-directory-picker.test.ts`. The mock only replaces the system dialog's user return value; UI → preload → main, save and re-edit all execute for real. It does not claim to cover mouse multi-select inside the OS native window. Unit tests cover the Host/platform boundary and the failure/in-flight states. The existing local directory browsing E2E switches to the native dialog mock in step. Real phone connection and Windows/Linux GUI need separate verification.

## Verification record (2026-09-15)

- Related unit tests: 5 files / 21 passed; `pnpm typecheck` and desktop `typecheck:e2e` passed; `pnpm lint` 0 errors / 47 pre-existing warnings.
- Electron: `desktop-e2e-20260915125744659-p84856-08e67d2dd0407c35`, 2/2 passed, covering NDP01/NDP02, the existing WCP01 delete-then-restart regression and light/dark screenshots.
- `architecture:check --changed --base HEAD` shows 0 violations; the default staging baseline check still has the pre-existing `packages/ui/src/root/resolveConversationWorkspaceTarget.ts` unmanaged-new-file from before this work, with no new violations added.
- Real phone pairing, SSH/WSL Host, Windows/Linux GUI and manual multi-select inside the native dialog were not run; these boundaries are not replaced by a desktop dialog mock.
