# E2E business scenario catalog spec

## Goals and boundaries

Find E2E by "domain → scenario → case". The catalog reorganization does not change product behavior, assertions, case IDs or admission rules; candidate promotion must separately record manual review and replay evidence.

Desktop WDIO cases live in `packages/desktop/test/e2e/`; browser acceptance scripts still run under their own runners. The standalone CLI/CUA test entry is not merged into the desktop suite.

## Catalog contract

```text
packages/desktop/test/e2e/
  <业务域>/<场景>/<case>.test.ts
  <业务域>/<场景>/manual-review/pending/<case>.test.ts
  conversation-session/remote/<场景>/...
  helpers/、pages/、reporting/、fixtures/   # 共享测试设施
packages/web/test/e2e/
  remote-control/<场景>/manual-review/pending/<case>.mjs
  sharing/<场景>/manual-review/pending/<case>.mjs
```

- Classify by primary assertion and user goal, not by author, version number, fix batch or run platform. Cross-scenario cases keep one copy, placed under their primary acceptance goal; filenames stay stable.
- `conversation-session` checks complete business flows in real conversations. Standalone settings, plugin store, browser and scheduled-task management go to their respective domains; a conversation flow is not classified into settings just because it opens settings midway.
- Formal vs candidate state is expressed by the `manual-review/pending` path. Promotion only removes those two directory levels, keeping domain and scenario. Catalog reorganization is not manual review, promotion or Docker admission.
- Default runs and the formal coverage audit discover scenario directories recursively, excluding `manual-review` at any depth; explicitly named candidates can still run. SSH environment gates, remote queues and the admitted Docker set keep their original members.
- fixtures keep using the stable `<fixture-domain>/<caseName>.json` index; scenario directories do not copy fixtures. A manifest/provider fixture's `spec` points at the formal target of the kept scenario; candidates do not write their current pending path. File fixtures, markers, request classification and timing policy are unchanged.
- When moving files, synchronously update imports, `import.meta`-based resource paths, fixture metadata, the coverage matrix, run commands, CI manifests and duration weights. Historical run artifacts and coverage conclusions are not regenerated.
- New cases first pick an existing scenario; only a genuinely independent business goal justifies a new scenario directory. Shared helpers are not copied with cases.

### 2026-11-12 conversation and session candidate promotion

Fixed staging baseline `b50bd18a752f`; the two macOS hosts have identical source.
Of this round's 80 candidate files, 33 were promoted after completing formal isolated-fixture and default replays, each round 45/45 passing.
conversation-session has 47 pending files left; all of desktop has 73 left.
Per-file paths, run artifacts, special environment constraints and failures: see [覆盖矩阵](conversation-session-e2e-coverage-matrix.md#2026-11-12-对话与会话候选转正).
No product behavior was modified, no assertions relaxed, and no Docker preset added.

### 2026-11-10 manual review and promotion replay

This round reviewed 30 candidate files; the user confirmed the manual review. The 25 files below completed the promotion dry run, formal-path
isolated-fixture replay and default replay: 50/50 passing and 0 skipped in each of the two rounds. The default replay consists of the local batch's 24 files,
49 tests (`packages/desktop/.e2e-artifacts/promotion-1110-default`) and the SSH batch's 1 file,
1 test (`packages/desktop/.e2e-artifacts/local-docker-20261110103028-ab4b1b`).
The independent replay artifacts in the table all live under `packages/desktop/.e2e-artifacts/`; each file loads only `common.json` and its own fixture.
The SSH independent round uses the runner's `E2E_PROVIDER_REPLAY_FIXTURE_MODE=strict-case-local`; the default round uses `compatible`;
Both rounds launch the formal path via `harness/remote/run-local-docker.mjs`.

Original assertions, performance thresholds and the business scenario catalog are kept. The two browser files use the formal V4 helper; history search reuses
`isIsolatedE2EHomeDir`, fixing the old basename guard's mistaken rejection of the default `.e2e-home`. Both rounds verified
history search under the default HOME; a plain HOME is still rejected, and product search logic is unchanged.
The 16 model-free files declare `providerRequestPolicy: "none"`; independent replay captures all showed zero model requests.
Plugin response contracts and synthetic-data boundaries: see [插件覆盖矩阵](plugin-management-lifecycle-e2e-coverage-matrix.md).

| Formal entry (relative to `packages/desktop/test/e2e/`) | Tests | Independent replay artifacts |
| --- | ---: | --- |
| `bots/delivery/bot-large-attachment.test.ts` | 12 | `promotion-1110-explicit-01` |
| `browser/files/browser-download-navigation-address.test.ts` | 1 | `promotion-1110-explicit-02` |
| `browser/files/browser-local-html-preview.test.ts` | 1 | `promotion-1110-explicit-03` |
| `plugins/extensions/plugin-extension-entries.test.ts` | 2 | `promotion-1110-explicit-04` |
| `plugins/extensions/plugin-extension-host-runtime.test.ts` | 1 | `promotion-1110-explicit-05` |
| `plugins/extensions/plugin-extension-jarvis-host.test.ts` | 2 | `promotion-1110-explicit-06` |
| `plugins/extensions/plugin-extension-logs.test.ts` | 1 | `promotion-1110-explicit-07` |
| `plugins/extensions/plugin-extension-mention.test.ts` | 2 | `promotion-1110-explicit-08` |
| `plugins/extensions/plugin-extension-network.test.ts` | 1 | `promotion-1110-explicit-09` |
| `plugins/extensions/plugin-extension-plugin-project.test.ts` | 1 | `promotion-1110-explicit-10` |
| `plugins/extensions/plugin-extension-session-approvals.test.ts` | 1 | `promotion-1110-explicit-11-final` |
| `plugins/extensions/plugin-extension-sessions-read.test.ts` | 2 | `promotion-1110-explicit-12` |
| `plugins/extensions/plugin-extension-sessions-write.test.ts` | 2 | `promotion-1110-explicit-13` |
| `plugins/extensions/plugin-extension-settings.test.ts` | 1 | `promotion-1110-explicit-14` |
| `plugins/extensions/plugin-extension-start-draft.test.ts` | 1 | `promotion-1110-explicit-15` |
| `plugins/extensions/plugin-extension-views.test.ts` | 1 | `promotion-1110-explicit-16` |
| `plugins/extensions/plugin-store-extension-compat.test.ts` | 1 | `promotion-1110-explicit-17` |
| `settings/agent/settings-agent-behavior.test.ts` | 3 | `promotion-1110-explicit-18` |
| `settings/general/settings-navigation-search.test.ts` | 4 | `promotion-1110-explicit-19` |
| `ui-shell/composer/draft-greeting-layout.test.ts` | 1 | `promotion-1110-explicit-20` |
| `ui-shell/navigation/sidebar-rich-content-performance.test.ts` | 2 | `promotion-1110-explicit-21` |
| `ui-shell/navigation/sidebar-toggle-performance.test.ts` | 2 | `promotion-1110-explicit-22` |
| `workspace/projects/project-native-directory-picker.test.ts` | 1 | `promotion-1110-explicit-23` |
| `ui-shell/navigation/command-center-history-search.test.ts` | 3 | `promotion-1110-explicit-24` |
| `conversation-session/remote/connection/conversation-session-remote-draft-prewarm.test.ts` | 1 | `local-docker-20261110102824-d5e7e3` |

The other 5 files stay pending, with failures and unverified items recorded separately:

| Candidate file | This round's result and uncovered items |
| --- | --- |
| `plugin-extension-sessions.test.ts` | Failed: the sidebar launch page was invisible after returning from settings; the launch-page authorization row and audit fields after undo are unfinished. Evidence: `desktop-e2e-20261110-091822-523`. |
| `office-preview-security.test.ts` | OPS01/03 passed; OPS02 timed out waiting for the XLSX Canvas, so the following external-link and worksheet-jump steps did not run. Evidence: same as above. |
| `conversation-session-streaming-history-performance.test.ts` | Failed: the compact request lacked a fixture, the replay service returned 500, and the streaming-performance and later navigation assertions were never reached. Evidence: `promotion-1110-pending-extra`. |
| `windows-tray-export-logs.test.ts` | Not run: currently on macOS, needs a real Windows machine; a platform skip must not count as a pass. |
| `conversation-session-snapshot-retention.test.ts` | Not run: a standalone `node:test + CDP` production renderer case; formal runner admission is not complete yet, so it cannot be moved directly into WDIO. |

This round verified macOS Electron, the SSH Linux arm64 server side and each case's existing browser / real shared-host paths;
this is not equivalent to real-phone or Windows/Linux desktop verification. No Docker preset or three-platform CI admission was added.

Code checks: desktop E2E and root type checks, lint, architecture check and the conversation coverage audit all pass;
lint's 671 existing warnings are all outside this change's files. Test and JSON format, path and fixture contract checks pass.

### 2026-11-11 reply-language case promotion

The user confirmed the manual review. The 2 files below were promoted; formal-path isolated-fixture replay and default replay each passed 3/3 with 0 skipped; artifacts are all under `packages/desktop/.e2e-artifacts/`.

| Formal entry (relative to `packages/desktop/test/e2e/`) | Tests | Independent replay artifacts | Default replay artifacts |
| -------------------------------------------------------------------------- | -----: | --------------------------------- | --------------------------------- |
| `conversation-session/context/conversation-session-reply-language.test.ts` |      2 | `desktop-e2e-20261111-150547-179` | `desktop-e2e-20261111-150744-654` |
| `settings/agent/settings-agent-behavior-reply-language.test.ts`            |      1 | `desktop-e2e-20261111-150938-754` | `desktop-e2e-20261111-151050-649` |

- The reply-language cases (RL01-RL09, non-MCS and MCS variants) were promoted with `e2e:promote --reviewed --apply`, `audit:conversation-session-coverage` passed; the independent replay loads only `common.json` and this case's fixture.
- SAB04 was promoted manually following the settings domain's existing practice: add same-named files under `fixtures/cases/settings/` and `fixtures/upstream/settings/`, declaring `providerRequestPolicy: "none"`; neither round's agent logs showed model requests.
- This round verified only macOS Electron; native Windows passed before the rebase to staging, Linux and real phones were not verified. RL lives under `conversation-session/**` and runs with CI's conversation-session manifest; SAB04 is not in the CI manifest; no Docker preset was added.

## Business domain navigation

| Directory | Scope | Files |
| ----------------------------------------------------------------------------- | ------------------------ | -----: |
| [auth-config](../../packages/desktop/test/e2e/auth-config/)                   | Sign-in and credentials |     12 |
| [automations](../../packages/desktop/test/e2e/automations/)                   | Scheduled and idle task management |      7 |
| [bots](../../packages/desktop/test/e2e/bots/)                                 | Bot message intake and delivery |     18 |
| [browser](../../packages/desktop/test/e2e/browser/)                           | Built-in browser |     17 |
| [coding-plan](../../packages/desktop/test/e2e/coding-plan/)                   | Plans, upgrades and entitlements |      8 |
| [conversation-session](../../packages/desktop/test/e2e/conversation-session/) | In-conversation business flows |    581 |
| [feedback](../../packages/desktop/test/e2e/feedback/)                         | Help, feedback and logs |      6 |
| [git](../../packages/desktop/test/e2e/git/)                                   | Git commits and worktree |      2 |
| [infrastructure](../../packages/desktop/test/e2e/infrastructure/)             | Startup and test-run infrastructure |      5 |
| [plugins](../../packages/desktop/test/e2e/plugins/)                           | Plugin management and extensions |     38 |
| [remote-control](../../packages/desktop/test/e2e/remote-control/)             | Desktop remote-control entry |      5 |
| [resource-manager](../../packages/desktop/test/e2e/resource-manager/)         | Resource management and telemetry |      5 |
| [settings](../../packages/desktop/test/e2e/settings/)                         | Settings, model providers and shortcuts |     26 |
| [ui-shell](../../packages/desktop/test/e2e/ui-shell/)                         | Main UI, sidebar and panels |     27 |
| [usage-stats](../../packages/desktop/test/e2e/usage-stats/)                   | Usage statistics |      1 |
| [workspace](../../packages/desktop/test/e2e/workspace/)                       | Project workspaces and files |     14 |

Conversation remote scenarios live in `conversation-session/remote/` and keep the conversation fixture contract; `remote-control` checks the desktop remote-control switch and sign-in entry.

## Desktop classification index

Numbers are a snapshot from the 2026-11-09 directory reorganization and do not count this round's promotions; they are not `it` counts or pass counts. 759 WDIO files (533 formal, 226 candidate) and 13 browser acceptance scripts; candidate cases not yet run or already failing keep their original state.

| Domain / Scenario | Formal WDIO | Candidate WDIO | Browser scripts |
| ----------------------------------------------------------------------------------------------------------------------- | --------: | --------: | ---------: |
| [auth-config/credentials](../../packages/desktop/test/e2e/auth-config/credentials/)                                     |         1 |         4 |          0 |
| [auth-config/login](../../packages/desktop/test/e2e/auth-config/login/)                                                 |         3 |         1 |          0 |
| [auth-config/session](../../packages/desktop/test/e2e/auth-config/session/)                                             |         3 |         0 |          0 |
| [automations/off-peak](../../packages/desktop/test/e2e/automations/off-peak/)                                           |         3 |         0 |          0 |
| [automations/schedule](../../packages/desktop/test/e2e/automations/schedule/)                                           |         3 |         0 |          0 |
| [automations/workflows](../../packages/desktop/test/e2e/automations/workflows/)                                         |         1 |         0 |          0 |
| [bots/channels](../../packages/desktop/test/e2e/bots/channels/)                                                         |         6 |         1 |          0 |
| [bots/delivery](../../packages/desktop/test/e2e/bots/delivery/)                                                         |         4 |         1 |          0 |
| [bots/runtime](../../packages/desktop/test/e2e/bots/runtime/)                                                           |         6 |         0 |          0 |
| [browser/design](../../packages/desktop/test/e2e/browser/design/)                                                       |         5 |         0 |          0 |
| [browser/files](../../packages/desktop/test/e2e/browser/files/)                                                         |         1 |         2 |          0 |
| [browser/permissions](../../packages/desktop/test/e2e/browser/permissions/)                                             |         2 |         0 |          0 |
| [browser/settings](../../packages/desktop/test/e2e/browser/settings/)                                                   |         1 |         0 |          0 |
| [browser/tabs](../../packages/desktop/test/e2e/browser/tabs/)                                                           |         4 |         2 |          0 |
| [coding-plan/account](../../packages/desktop/test/e2e/coding-plan/account/)                                             |         3 |         0 |          0 |
| [coding-plan/highspeed](../../packages/desktop/test/e2e/coding-plan/highspeed/)                                         |         0 |         2 |          0 |
| [coding-plan/upgrade](../../packages/desktop/test/e2e/coding-plan/upgrade/)                                             |         3 |         0 |          0 |
| [conversation-session/attachments](../../packages/desktop/test/e2e/conversation-session/attachments/)                   |        11 |         1 |          0 |
| [conversation-session/automations](../../packages/desktop/test/e2e/conversation-session/automations/)                   |         9 |         2 |          0 |
| [conversation-session/background](../../packages/desktop/test/e2e/conversation-session/background/)                     |         8 |         2 |          0 |
| [conversation-session/branching](../../packages/desktop/test/e2e/conversation-session/branching/)                       |        10 |         3 |          0 |
| [conversation-session/browser-use](../../packages/desktop/test/e2e/conversation-session/browser-use/)                   |         5 |         2 |          0 |
| [conversation-session/composer](../../packages/desktop/test/e2e/conversation-session/composer/)                         |        12 |         3 |          0 |
| [conversation-session/context](../../packages/desktop/test/e2e/conversation-session/context/)                           |        10 |         2 |          0 |
| [conversation-session/editing](../../packages/desktop/test/e2e/conversation-session/editing/)                           |         5 |         2 |          0 |
| [conversation-session/entitlements](../../packages/desktop/test/e2e/conversation-session/entitlements/)                 |         7 |         0 |          0 |
| [conversation-session/execution](../../packages/desktop/test/e2e/conversation-session/execution/)                       |        10 |         2 |          0 |
| [conversation-session/goals](../../packages/desktop/test/e2e/conversation-session/goals/)                               |         9 |         1 |          0 |
| [conversation-session/history](../../packages/desktop/test/e2e/conversation-session/history/)                           |         5 |         1 |          0 |
| [conversation-session/hooks](../../packages/desktop/test/e2e/conversation-session/hooks/)                               |         2 |         1 |          0 |
| [conversation-session/models](../../packages/desktop/test/e2e/conversation-session/models/)                             |        40 |         5 |          0 |
| [conversation-session/permissions](../../packages/desktop/test/e2e/conversation-session/permissions/)                   |        16 |         0 |          0 |
| [conversation-session/planning](../../packages/desktop/test/e2e/conversation-session/planning/)                         |         9 |         0 |          0 |
| [conversation-session/plugins](../../packages/desktop/test/e2e/conversation-session/plugins/)                           |        18 |         3 |          0 |
| [conversation-session/presentation](../../packages/desktop/test/e2e/conversation-session/presentation/)                 |        16 |         9 |          0 |
| [conversation-session/projects](../../packages/desktop/test/e2e/conversation-session/projects/)                         |        14 |        10 |          0 |
| [conversation-session/queue](../../packages/desktop/test/e2e/conversation-session/queue/)                               |        13 |         2 |          0 |
| [conversation-session/remote/configuration](../../packages/desktop/test/e2e/conversation-session/remote/configuration/) |         7 |        12 |          0 |
| [conversation-session/remote/connection](../../packages/desktop/test/e2e/conversation-session/remote/connection/)       |        15 |        21 |          0 |
| [conversation-session/remote/data-sync](../../packages/desktop/test/e2e/conversation-session/remote/data-sync/)         |         0 |        15 |          0 |
| [conversation-session/remote/execution](../../packages/desktop/test/e2e/conversation-session/remote/execution/)         |         8 |         7 |          0 |
| [conversation-session/remote/installation](../../packages/desktop/test/e2e/conversation-session/remote/installation/)   |         7 |        21 |          0 |
| [conversation-session/remote/mobile](../../packages/desktop/test/e2e/conversation-session/remote/mobile/)               |         0 |         8 |          0 |
| [conversation-session/remote/navigation](../../packages/desktop/test/e2e/conversation-session/remote/navigation/)       |        17 |        13 |          0 |
| [conversation-session/runtime](../../packages/desktop/test/e2e/conversation-session/runtime/)                           |        11 |        10 |          0 |
| [conversation-session/session-control](../../packages/desktop/test/e2e/conversation-session/session-control/)           |         3 |         4 |          0 |
| [conversation-session/sharing](../../packages/desktop/test/e2e/conversation-session/sharing/)                           |         3 |         2 |          0 |
| [conversation-session/smoke](../../packages/desktop/test/e2e/conversation-session/smoke/)                               |         2 |         0 |          0 |
| [conversation-session/subagents](../../packages/desktop/test/e2e/conversation-session/subagents/)                       |        19 |         2 |          0 |
| [conversation-session/task-management](../../packages/desktop/test/e2e/conversation-session/task-management/)           |        20 |         4 |          0 |
| [conversation-session/telemetry](../../packages/desktop/test/e2e/conversation-session/telemetry/)                       |         4 |         2 |          0 |
| [conversation-session/tools](../../packages/desktop/test/e2e/conversation-session/tools/)                               |        29 |         1 |          0 |
| [conversation-session/workflows](../../packages/desktop/test/e2e/conversation-session/workflows/)                       |        25 |         0 |          9 |
| [feedback/help](../../packages/desktop/test/e2e/feedback/help/)                                                         |         3 |         0 |          0 |
| [feedback/logs](../../packages/desktop/test/e2e/feedback/logs/)                                                         |         1 |         1 |          0 |
| [feedback/upload](../../packages/desktop/test/e2e/feedback/upload/)                                                     |         1 |         0 |          0 |
| [git/commit](../../packages/desktop/test/e2e/git/commit/)                                                               |         1 |         0 |          0 |
| [git/worktrees](../../packages/desktop/test/e2e/git/worktrees/)                                                         |         0 |         1 |          0 |
| [infrastructure/lifecycle](../../packages/desktop/test/e2e/infrastructure/lifecycle/)                                   |         1 |         0 |          0 |
| [infrastructure/smoke](../../packages/desktop/test/e2e/infrastructure/smoke/)                                           |         4 |         0 |          0 |
| [plugins/extensions](../../packages/desktop/test/e2e/plugins/extensions/)                                               |         0 |        15 |          0 |
| [plugins/installation](../../packages/desktop/test/e2e/plugins/installation/)                                           |         6 |         4 |          0 |
| [plugins/marketplace](../../packages/desktop/test/e2e/plugins/marketplace/)                                             |         6 |         2 |          0 |
| [plugins/runtime](../../packages/desktop/test/e2e/plugins/runtime/)                                                     |         3 |         1 |          0 |
| [plugins/telemetry](../../packages/desktop/test/e2e/plugins/telemetry/)                                                 |         1 |         0 |          0 |
| [remote-control/authentication](../../packages/desktop/test/e2e/remote-control/authentication/)                         |         1 |         2 |          0 |
| [remote-control/connection](../../packages/desktop/test/e2e/remote-control/connection/)                                 |         0 |         1 |          1 |
| [resource-manager/network](../../packages/desktop/test/e2e/resource-manager/network/)                                   |         1 |         0 |          0 |
| [resource-manager/processes](../../packages/desktop/test/e2e/resource-manager/processes/)                               |         1 |         0 |          0 |
| [resource-manager/storage](../../packages/desktop/test/e2e/resource-manager/storage/)                                   |         1 |         0 |          0 |
| [resource-manager/telemetry](../../packages/desktop/test/e2e/resource-manager/telemetry/)                               |         2 |         0 |          0 |
| [settings/agent](../../packages/desktop/test/e2e/settings/agent/)                                                       |         2 |         1 |          1 |
| [settings/general](../../packages/desktop/test/e2e/settings/general/)                                                   |         4 |         1 |          0 |
| [settings/mcp](../../packages/desktop/test/e2e/settings/mcp/)                                                           |         1 |         2 |          0 |
| [settings/providers](../../packages/desktop/test/e2e/settings/providers/)                                               |        11 |         0 |          0 |
| [settings/shortcuts](../../packages/desktop/test/e2e/settings/shortcuts/)                                               |         3 |         0 |          0 |
| [ui-shell/composer](../../packages/desktop/test/e2e/ui-shell/composer/)                                                 |         2 |         1 |          0 |
| [ui-shell/marketing](../../packages/desktop/test/e2e/ui-shell/marketing/)                                               |         6 |         0 |          0 |
| [ui-shell/navigation](../../packages/desktop/test/e2e/ui-shell/navigation/)                                             |         5 |         4 |          0 |
| [ui-shell/panels](../../packages/desktop/test/e2e/ui-shell/panels/)                                                     |         5 |         1 |          0 |
| [ui-shell/performance](../../packages/desktop/test/e2e/ui-shell/performance/)                                           |         0 |         0 |          1 |
| [ui-shell/permissions](../../packages/desktop/test/e2e/ui-shell/permissions/)                                           |         1 |         0 |          0 |
| [ui-shell/updates](../../packages/desktop/test/e2e/ui-shell/updates/)                                                   |         0 |         0 |          1 |
| [usage-stats/application](../../packages/desktop/test/e2e/usage-stats/application/)                                     |         1 |         0 |          0 |
| [workspace/files](../../packages/desktop/test/e2e/workspace/files/)                                                     |         3 |         1 |          0 |
| [workspace/projects](../../packages/desktop/test/e2e/workspace/projects/)                                               |         0 |         1 |          0 |
| [workspace/recovery](../../packages/desktop/test/e2e/workspace/recovery/)                                               |         1 |         0 |          0 |
| [workspace/runtime](../../packages/desktop/test/e2e/workspace/runtime/)                                                 |         7 |         1 |          0 |

## Web browser acceptance

`remote-control` is divided into authentication, projects, transport; `sharing` into authentication, content, workflows. 18 entry scripts moved together with 4 same-scenario helpers/fixtures, keeping the original launch method and candidate state.

## Run examples

```bash
# 正式场景集合；默认继续排除候选和不满足环境门禁的远程 case。
pnpm --filter @spark/desktop test:e2e -- --spec './test/e2e/conversation-session/queue/**/*.test.ts'

# 单个正式用例。
pnpm --filter @spark/desktop test:e2e -- --spec './test/e2e/conversation-session/composer/conversation-session-first-send.test.ts'

# 候选转正预览：保留 editing 场景，不自动批准 review。
pnpm --filter @spark/desktop e2e:promote -- --spec './test/e2e/conversation-session/editing/manual-review/pending/conversation-session-edit.test.ts'
```

## Migration acceptance

1. Compare the filename sets, formal/candidate sets, Docker presets, remote queues and CI weights before and after migration, ensuring nothing was added, missed or duplicated.
2. Run the engineering regression, verifying nested discovery, candidate exclusion, environment gates, fixture formal targets, and promotion and admission paths.
3. Run the E2E type check, root type check, lint, architecture check, fixture check and conversation coverage audit; check for old-path leftovers and file resource resolution.
4. Use a real desktop runner to verify smoke and representative case-local replay after the move; browser scripts check resource and module paths. Directory migration verification does not extend existing platform or business coverage claims.

Related workflows: [会话开发流程](conversation-session-e2e-development-workflow.md), [容器运行](desktop-e2e-container.md), [正式覆盖矩阵](conversation-session-e2e-coverage-matrix.md).
