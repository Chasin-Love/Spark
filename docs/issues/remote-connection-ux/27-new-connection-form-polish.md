# 27: New Connection Form Layout and Colors

Status: done

**Parent:** [#01 — Remote connection interaction and visual experience optimization](01-remote-connection-ux-optimization.md)

**Spec:** [Remote device connection UX spec · RDUX-27](../../architecture/remote-device-connection-ux-spec.md#新建连接表单rdux-272026-10-14)

**What to build:** The form shared by the settings entry "新建连接" and the project/chat entry "新建 SSH 连接", adjusted per spec for the header, type switch, SSH config import, field layout, paste splitting, inline validation, Docker/WSL hints, colors and footer. Only the UI layer changes, never the connection flow, protocol or `useRemoteConnectionForm` state semantics.

**Blocked by:** None. Reuses [#17](17-typed-remote-device-addition.md)'s settings entry categorized form.

## Acceptance criteria

- [x] The settings entry shows no step bar or description sentence, with the title "新建连接" and a live connection-target preview under the title; the project/chat entry keeps the three-step bar and shows the type label next to the title.
- [x] The type switch is a segmented control with icons, the selected item using its type color; auth methods and the Docker input mode stay neutral.
- [x] The settings entry "从 SSH config 导入" opens a searchable popover, showing an association chip after selection; × only removes the association and keeps the filled values; disabled when there is no Host; a read failure shows a warning and allows manual filling. The project/chat entry shows no alias entry.
- [x] Host and port share one row; username takes its own row; advanced options have no dashed divider.
- [x] Pasting `user@host`, `user@host:port` or `ssh user@host -p N` into the host box auto-splits and shows the "已识别" hint; other content pastes as-is; pasting removes the alias association.
- [x] On open, focus is on the host; after import, focus moves to the first empty required field.
- [x] Validation errors show below the field, associated via `aria-describedby`, with focus moving to the first erroring field and no validation text in the footer; the edit connection dialog reuses the same validation function and inline errors.
- [x] Docker / WSL lost the top description paragraph; an unavailable Docker shows a warning card, and no running containers shows a neutral hint.
- [x] The settings entry footer is right-aligned; the project/chat entry has back on the left and connect on the right.
- [x] The dialog's top edge is pinned at 10% of the viewport, never moving when switching auth method or type.
- [x] Chinese and English, light and dark themes, 1440 / 480px all fully visible; all existing testids kept, with `remote-ssh-config-import`, `remote-ssh-config-alias-chip`, `remote-new-connection-preview` added.

## Verification

- UI unit tests: `parseSshPasteTarget` table tests; `collectRemoteFormFieldErrors` rules; form header, type switch, import/association chip, paste, focus, inline validation, both entries' footers and the edit dialog.
- Desktop E2E: update the affected assertions in `conversation-session-settings-connection-completion`, `conversation-session-ssh-remote-three-screen` and `conversation-session-remote-accessibility`; the cases stay pending.
- Type checks, lint, the architecture gate, affected unit tests.

## Deferred verification

- [ ] Real WSL discovery and manual addition on Windows.
- [ ] Real end-to-end regression of the Web / phone remote-control entries.

## Completion evidence (2026-10-14)

- Implementation: the header preview and step bar are in `RemoteConnectionWizardChrome.tsx`; the type switch, import and footer in `RemoteConnectionDialogContent.tsx`; field layout, segmented control, alias popover, paste splitting and inline errors in `RemoteConnectionFields.tsx`; the single validation source `collectRemoteFormFieldErrors`, the preview `formatRemoteDraftPreview` and the paste parsing `parseSshPasteTarget` in `lib/remoteConnectionWizard.ts`; the type color source `REMOTE_KIND_PRESENTATION`. The edit connection dialog dropped its own field validation in favor of the same function.
- Unselected segmented control items hint keyboard focus with `focus-visible:bg-hover`: the global styles have disabled focus outline / box-shadow since `2bb283f474`. `settings-connection-completion`'s original outline assertion must fail after that commit, so it now asserts `:focus-visible`.
- Verification: `pnpm typecheck`, `pnpm lint` (0 errors), `pnpm architecture:check --changed` (0 violations), and the new and affected UI unit tests passed. `conversation-session-settings-connection-completion.test.ts` ran locally on macOS Desktop + a dedicated Linux SSH container, 2/2 passed, covering empty-form inline validation and focus, the import association chip and focus, the header preview, the unmoving top edge when switching auth methods, paste splitting, the Docker type color and the removed description paragraph, with screenshots covering Chinese and English, light and dark themes, 1440 / 480px.
- `conversation-session-ssh-remote-three-screen.test.ts`: the import button, first-install confirmation and add device passed; afterwards the E2E environment's "登录已过期" dialog blocked it, leaving offline reconnect and the collapse-failure section unfinished.
- `conversation-session-remote-accessibility.test.ts`: the form keyboard section (including the segmented control `:focus-visible`) passed; afterwards the case still waited for the settings entry to reach the directory screen, conflicting with #16/#17's in-settings completion semantics (the connection log shows `remote-connected` already). That is a pre-existing stale assertion, and this ticket did not rewrite the case's second half. The new "focus host on open" assertion sits in the second half and never ran.
- Root affected unit tests (`--base f67f7570ba`): 1393/1395 files passed; `packages/services`' 3 plan endpoint assertions (`z.ai` vs `z.ai`) fail identically on baseline `f67f7570ba`, unrelated to this ticket.

## Follow-up fixes (2026-10-14)

After review, `870fc0e012` fixed four spots: a whitespace-only port constructed `port: 0` (construction now reads the same trimmed value as validation); paste parsing split a wrong username out of `ssh://user@host` and `user:password@host` (usernames now exclude `:` and `/`, pasting as-is); the Docker empty dropdown now fixedly shows "选择正在运行的容器" (the reason copy restored); and opening the edit dialog from "修改主机" now lands validation focus on the flagged host (only fields with error descriptions get focused). UI unit tests cover all four; desktop E2E adds RDUX27-1.
