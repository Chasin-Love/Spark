# Per-device workspace memory settings

## Behavior

- Desktop「设置 → 记忆」 reuses the other settings pages' device-grouped Scope menu, icons, selected state and keyboard interaction.
- The memory toggle is a device-level setting, listing only each device's「用户」, never projects. It defaults to the device holding the current project; the local machine is always selectable, remote lists only connected devices. Opening a project on that device is not required.
- Selecting local reads/writes the base Local Host `settingService`; selecting remote reads/writes the existing source-settings attachment's `settingService`. No new Server RPC is added, and the two ends' toggles are not synced.
- While loading, the previous device's toggle is not shown. The toggle is disabled while saving and updates with the server-confirmed result; a failure shows an error, never a save success. Each request binds to the service at launch, and a late result must not overwrite a new device.
- When the selected remote disconnects, the target name is kept with the shared offline notice, hiding the toggle; it does not fall back to local. The user may pick local manually, and may reselect the remote after reconnect.
- A local manual change still writes back the local onboarding record; the remote never modifies the local onboarding record.
- `memoryEnabled` defaults to false. New root sessions and true cold resumes read the latest value; existing Runtimes, forks and sub-agents keep the original inheritance rules.
- Memory file viewing stays limited to the local desktop; selecting remote shows only the toggle plus a note that remote details are unavailable, never reading the local catalog to impersonate the remote. File sync is out of scope.
- Web / phone reuse the current Host's toggle and the local desktop viewing hint, never requesting a new source-settings attachment.

```text
shared Scope owner → selected device → local base / remote source-settings
                                  │
                                  ├─ setting.get → toggle
                                  └─ setting.update → that device's setting.json
                                                       └─ new Runtime read
device offline → shared blocked notice (no read/write)
```

## Acceptance

`MEM-DEVICE-01`: a real SSH Docker target; the menu matches the other settings pages with only device-user options; the remote default value and enable/disable are isolated from the local value; switching and re-entering the page read back correctly; local memory files stay viewable, and the remote never mixes in local files.

`MEM-DEVICE-02`: disconnecting with the remote selected hides the toggle, keeps the remote target and allows switching to local; after reconnect it reads back the remote saved value.

`MEM-DEVICE-03`: during local/remote switching the previous device's value must not show; on a save failure the original value stays and retry is allowed; the menu and toggle are reachable across wide/narrow desktop windows and light/dark themes.

The case lives at `packages/desktop/test/e2e/conversation-session/remote/configuration/conversation-session-remote-memory-settings.test.ts`, run via `node harness/remote/run-local-docker.mjs <spec>`, also regressing SSH P0, the existing R3 settings Scope and local Memory cases. Promoted; the formal review evidence is in [转正记录](../testing/conversation-session-e2e-coverage-matrix.md#2026-11-10-候选转正验收).

Phone browser acceptance: `pnpm exec tsx packages/desktop/test/e2e/settings/agent/manual-review/pending/memory-settings-mobile.mjs`. The real memory component writes two isolated SettingServices via WebSocket RPC; covers 390 / 768 widths and Zai Light / Dark, asserting the current Host writes, the other end is unchanged, the desktop device menu is not shown and the catalog is not read. This does not impersonate a physical phone or real relay pairing verification.

## Historical verification record (2026-11-04)

- Path A: local macOS arm64, Docker SSH container `uname -m = aarch64`.
- Baseline UI (`cbde5bb2ed710532f37dd9cce275539bb1a343ea`): `local-docker-20261104095919-36f094`, the first case failed at the missing `settings-memory-device-trigger`, confirming it detects the original problem.
- First implementation: `local-docker-20261104100532-71e0fd`. MEM-DEVICE-01/02 and the local Memory session regression passed. The remaining cases exposed problems with the test menu-open action, the old memory page lacking a Scope wait condition, and P0 looking projects up by display name; later runs used the existing pointerdown menu action, updated the Scope expectation, and P0 now verifies ownership by stable workspace identity.
- Re-run: `local-docker-20261104101204-57bef5`, 3 specs and 5 cases all passed; including MEM-DEVICE-01/02/03, SSH P0 and R3 Scope. Commands:

```sh
SPARK_E2E_MANUAL_REVIEW=1 node harness/remote/run-local-docker.mjs \
  packages/desktop/test/e2e/conversation-session/remote/configuration/conversation-session-remote-memory-settings.test.ts \
  packages/desktop/test/e2e/conversation-session/remote/connection/conversation-session-ssh-remote-p0.test.ts \
  packages/desktop/test/e2e/conversation-session/remote/configuration/conversation-session-r3-settings-scopes.test.ts
```

Menu-expanded visual review: `local-docker-20261104101729-fe23eb`, the 3 new cases all passed again. Screenshots were taken after explicitly asserting the menu was expanded; Chinese/English, wide/narrow windows and light/dark themes were reviewed; screenshots are in that run's `memory-devices/`.

Each run's report lives at `packages/desktop/.e2e-artifacts/<runId>/summary.json`. Phone browser screenshots live at `packages/desktop/.e2e-artifacts/memory-settings-mobile/`.

Typecheck, E2E typecheck, Lint, architecture check, fixture check, coverage audit and the remote target inventory check passed; Lint's pre-existing warnings are out of scope, and this memory component has no Hooks warnings. The remote target inventory engineering test passed 8/8; the phone browser two-end isolation scenarios all passed.

Same-machine Docker does not cover real cross-machine networks, Windows dev machines, VPNs or live accounts. This historical batch was not promoted; the current formal status follows this page's「验收」and the coverage matrix.
