# v3.17.2 → 85f44599309 remote change E2E verification record (2026-11-04)

## Scope and conclusion

- Scope: 36 commits in `v3.17.2..85f44599309` covering remote, phone remote control, data sync, server-cli and the settings page.
- Conclusion:
  - All changes in this round take effect on the real chain: all new or modified cases pass.
  - No regression introduced by this round was found. All existing remote cases such as SSH p0, connection, reconnect, update, install and phone pass.
  - No business code bug was confirmed.
  - The failures found while running were all test environment or test case problems, and 5 were fixed, see "Test environment and case fixes".
  - MP-UI-06 fails intermittently on the v3.17.2 baseline too, so it was not introduced in this round, and the root cause is not confirmed, see "Open items".

## Environment

- Dev machine: macOS arm64, Docker 29.4 (OrbStack).
- Path A: `node harness/remote/run-local-docker.mjs <spec...>`. Container image `forge-remote-ssh:test`, and `uname -m` is `aarch64`.
  The old-glibc case uses `forge-remote-ssh:glibc227` (ubuntu 18.04, glibc 2.27).
- Local UI and AUTH cases use `node scripts/run-windows-e2e-shards.mjs --spec <spec>`, which is the entry of `pnpm test:e2e`.
- Artifacts: `packages/desktop/.e2e-artifacts/<runId>/summary.json`.
- In the evidence that a change takes effect, the "failed before the change" part reuses the repro runIds recorded in each commit, and this round only reran the post-change version.
  The release cleanup is an exception, where this round compared the old package and the new package.

## New changes taking effect

| Commit | Scenario | Result (runId) |
| --- | --- | --- |
| `d05431d3fa7` `202c85eb886` | R3-UPDATE-INFLIGHT-01/02/03/04 | 4/4 passed（`local-docker-20261104155833-28af99`） |
| `93b8662c5a6` `9a623c32416` `3a05c2e31e4` | R3-UPDATE-CANCEL-01/02/03/04 | 4/4 passed（`local-docker-20261104154835-5f2a60`） |
| `196b85d0fca` `34434f5e7df` `9f22d500daa` `fec20b2df2a` `f7e76d6f0f2` | RPN-18a/b, DRS-RR-11, RPN-19-24b | 11/11 passed（`local-docker-20261104154837-fcccf7`） |
| `e9ff0eda947` | Zombie lock takeover (Docker transport) | passed（`local-docker-20261104155948-129fb7`） |
| `5ba3a06761c` | crash-loop details, Supervisor lock acquisition failure reason | 2/2 passed (same as above) |
| `1b79b2d9c6d` | SSH-P0-LIFE-04 symlink reconnect | passed (same as above) |
| `6661d0c6d8b` `c62185bb1c4` | R3A-BLD-09 old-glibc-runtime（glibc 2.27 real machine） | passed（`local-docker-20261104161606-913bc0`） |
| `0bab7b0298f` | release cleanup, manual container probe (path B), see below | 2 kept after the fix, grows to 4 before the fix |
| `a47355f234b` `3ac993b1a6b` | RDUX-13 / RDUX-13-02（including the `::1` profile） | passed（`local-docker-20261104155834-d9d5a1`） |
| `2f406c1978e` | MEM-DEVICE-01/02/03 | 3/3 passed (same as above) |
| `2f406c1978e` | Phone browser MEM-DEVICE-MOBILE local/remote，390/768px，light and dark themes | passed（`memory-settings-mobile.mjs`） |
| `09a44a38e14` `76b5538e4d5` `aa8136c1cfa` | DSYNC-09-01-05 | 5/5 passed（`local-docker-20261104160910-361164`） |
| `7cd54617545` | AUTH-09 | passed（`desktop-e2e-20261104162730712-p89168-8767adab241ff745`） |
| `d8ffd0558c8` `7e61900cab3` | AUTH-09-R（offline SSH target, phone, step 6 dialog） | passed（`local-docker-20261104160911-648172`） |
| `142faf84612` `754f846c4e9` `06850cdb772` `bdf273ccd19` | MRO04 remote terminal（`SPARK_E2E_MRO04_REMOTE=1`） | 2/2 passed（`local-docker-20261104172748-c238d7`） |
| `b9ab416d23d` | status panel, v4 scroll, held queue | passed（`desktop-e2e-20261104-160020-550`） |
| `8237935aa07` `ab66f1db2a3` `351e5a523a2` | settings page narrow screen, usage chart, provider title | US-AU-01-05, UP-00-02, MP-UI-01-05 passed (same as above); the 390px screenshot is normal |
| `613750fb786` | `e2eConversationPreparation.test.ts` | 8/8 passed |

### Release cleanup probe (`0bab7b0298f`)

Run `forge update --from-archive` as `dev` in a manual container: an offline update A→B→C, start the daemon on C, then update online to D, and finally reinstall D.

- After the fix (3.17.1 package): after each update `releases/` keeps only current and previous. Reinstalling the same release does not clean up. After the online handoff the daemon is still `ready`.
- Before the fix (3.16.3 package): the same flow, and `releases/` grows to 4.

## Regression (existing features)

| spec | Result (runId) |
| --- | --- |
| ssh-remote-p0、ssh-remote-connection-p0 | 2/2（`local-docker-20261104154633-0b391c`） |
| ssh-remote-connection-management、banner-reconnect、ssh-disconnect-experience | 4/4（`local-docker-20261104162750-787898`） |
| ssh-remote-cold-reconnect（SSH-P0-LIFE-01） | passed（`local-docker-20261104164223-0ab0ff`） |
| ssh-remote-three-screen（RDUX-10） | passed（`local-docker-20261104165019-00c9b6`） |
| background-connection（RDUX15-19/20） | passed（`local-docker-20261104170731-ca7dfe`） |
| r3-server-update cancel（R3A-UPG-03/04） | passed（`local-docker-20261104165016-742545`） |
| r3-restart-remote-service（R3A-BLD-11） | passed（`local-docker-20261104165017-8e20b9`） |
| r3-reinstall-damaged-release（R3A-BLD-12）、connection-log-contract | passed（`local-docker-20261104162752-e107a4`） |
| remote-install-progress（RDUX-16） | passed（`local-docker-20261104165021-e094c5`） |
| r3-settings-scopes（R3A-DEV-06） | passed（`local-docker-20261104155834-d9d5a1`） |
| data-sync scope-by-device、device-connect | 6/6（`local-docker-20261104161916-ec041b`、`local-docker-20261104160910-361164`） |
| r3-mobile + r3-mobile-permission（same run） | 3/3（`local-docker-20261104171310-6ad6ec`） |
| AUTH-08 session events | 2/2，also repeated 2 times under high load and all passed（`desktop-e2e-20261104171031422-p5045-c7a00e65e70ae741` etc.） |
| Engineering tests r3LocalDockerRunner, remoteAssetHttpProxy, authGateFixture, sourceServerUpdateFixture | All passed |

## Test environment and case fixes

Each item was first traced to its cause from the failure artifacts before any change. No change loosened an assertion.

1. **The test CDN environment leaked into other specs** (`harness/remote/remote-wdio-env.mjs`)
   - Symptom: when update-cancel and update-inflight ran in the same run, INFLIGHT-01 reported "资源下载失败" (resource download failed) on first install, and 02-04 failed as a consequence.
   - Cause: the test CDN environment variable applied to the whole wdio run.
   - Change: when a test CDN case is mixed with other specs, the runner errors out directly. A regression test was added first and confirmed failing before the implementation was changed. Running INFLIGHT alone passes 4/4.
2. **Concurrent runners shared the model replay capture directory** (`harness/remote/local-docker.mjs`)
   - Symptom: R3A-UPG-03/04 and R3A-BLD-11 reported "首发没有到达 provider" (the first send did not reach the provider). The capture records contained fixtures from other runs (`ssh-cold-reconnect-*`, `r3-restart-remote-service-*`).
   - Cause: wdio writes `upstream-runtime.json` and `upstream-provider.json` by default into the fixed `.e2e-network-capture`, and concurrent runs overwrite each other.
   - Change: set `SPARK_E2E_NETWORK_CAPTURE_DIR` per runId. A regression test was added first (red then green), then the two cases were rerun concurrently, and both passed.
3. **Two phone fixtures competed for matching each other** (`conversation-session-r3-mobile.json`)
   - Cause: the wide match `E2E_R3_MOBILE_` of r3-mobile also hit the `E2E_R3_MOBILE_PERMISSION_*` requests, and in the same run R3A-MOB-01 and R3A-MOB-04 both failed.
   - Change: exclude the permission marker in the two wide matches of title/main. After the change the two specs passed 3/3 in the same run.
4. **RDUX-16 did not recognize the container name of the local runner** (`conversation-session-remote-install-progress.test.ts`)
   - Cause: the container name regex missed `forge-local-remote-`, and the first assertion of the case failed.
   - Change: add this prefix. It passed after the change.
5. **RDUX15 had three unstable points** (`conversation-session-background-connection.test.ts`, `wdio.conf.ts`)
   - Cause 1: after clicking "新建任务" (New task) on a project row, the mouse stayed and triggered the project hover card, which covered the project selector of the composer and intercepted the click.
   - Cause 2: the local `docker ps` took longer than the default 5 seconds to return, and the container entry was not found.
   - Cause 3: the outer Mocha was fixed at 120 seconds, overriding the 20 minute budget declared in the case, and under high load it was cut off in the Docker segment.
   - Change: move the mouse away after clicking and wait for the card to close; wait for the container entry to appear; set the outer timeout to 20 minutes. It passed after the change.

Docs: `harness/remote/README.md` states that test CDN cases must be run alone.

Two other kinds of failure were caused by how this round was run, and no code was changed:

- When `wdio` was called directly no isolated HOME was set up, and AUTH-08 failed. Running via the official entry passed.
- Two phone specs running concurrently contended for port 5173.

## Open items

### MP-UI-06 (settings-ui-polish) intermittent failure: a pre-existing baseline problem, root cause not confirmed

- Symptom: the same case fails on 4 different assertions. What they have in common is that after clicking or opening the model edit dialog, it reads immediately and reads the old state:
  - After the follow-recommended switch is clicked, the Mapping is not cleared (line 1110).
  - After turning off follow and saving then reopening, the switch is still `true` (line 1104).
  - After the vision capability button is clicked it is not pressed.
  - After opening, the reasoning level editor is not visible (line 784).
- Frequency: HEAD at low load 1/3; v3.17.2 baseline 1/5 (runId `desktop-e2e-20261104173103390-p7730-f384bd2659eed5dc`).
- Relation to this scope: this scope changed `model-provider-section/` only in `ProviderFamilyHeader`, `h-8 → min-h-8`, and the baseline fails too, so it was not introduced by this change.
- Ruled out: the order and duration of the Host-side `savePersonalModelDraft` / `resolveModelConfig` are the same in the passing and failing runs. An external View refresh does not reset the edit draft (`editingModel` is fixed on open).
- The remaining explanations, which cannot be told apart yet:
  - The case reads the state before rendering completes (a case problem).
  - `useProviderModelDraft.change` computes from the `draft` and `currentModel` of the previous frame, and when the async `config.resolution` arrives it re-projects and overwrites the change the user just made (a product problem).
- Next check: add render-layer logging at the `change` of `useProviderModelDraft` and where the resolution is applied, or hold back the return of `resolveModelConfig` in E2E, to deterministically build the timing "click before resolution".
- Current handling: the case was not modified. This round once added a wait at line 1110, and since it could not be proven to be a case problem, it was reverted.

### AUTH-08 failed once under high concurrency

- Symptom: it failed once with 5 Electron instances concurrent and load about 17. There was no `manual-stop` in the log, which means the stop request did not reach Main.
- After that, 1 run alone, and 1 run each at load 22 and 13, all passed 2/2.
- The change this scope made to the AUTH-08 fixture is backward compatible: when no new argument is passed it takes the original value.
- Judged to be an intermittent failure under load, with no evidence pointing to business code.

## Not covered

- Real cross-machine network, Windows / Linux dev machines, the WSL transport, VPN, the online relay and accounts.
- x64 remote. This machine has only arm64 containers.
- E-SVC cases at the `--systemd` tier, and R3_SERVER_UPDATE_CASE=force, uninstall.
- Cancelling the download during first install (`5e55be9ab95`) has only the isolated probe evidence from commit time, and this round has no E2E.
