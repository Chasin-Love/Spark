# Provider refactor launch closeout master plan

> Status: Phase A is done; Phase B automation implementation is done, and the key E2E is waiting on the manual gate
>
> Last updated: 2026-08-25

## 1. Plan scope

The target architecture of the Provider refactor and Todo 00 through Todo 10 are done. This plan no longer designs another Provider architecture and does not reopen questions already ruled on; it is responsible for moving the current large branch from "main implementation done" to "ready for Release Candidate acceptance".

Follow-up work falls into four classes, advanced in this order:

```text
当前 Provider 重构分支
        |
        v
A. 合并最新 staging
        |
        | 形成唯一集成基线
        v
B. 补齐自动化测试与门禁
        |
        | 机器能够持续证明关键链路正确
        v
C. 完成真实环境与发布物验证
        |
        | 证明构建产物、账号和升级路径真实可用
        v
D. 完成工程与文档收尾
        |
        v
Provider Refactor Release Candidate
```

Before each phase starts, the detailed plan, impact surface and verification checklist for that phase are formed. This master plan fixes only the general direction, phase boundaries and completion criteria, to avoid hardcoding specific fixes before runtime evidence is obtained.

## 2. General principles

1. **The merged result of the latest staging is the only acceptance baseline.** A result where the current branch alone passes cannot replace verification of the final merged tree.
2. **Keep the single Provider/Model architecture already formed.** Merging and fixing must not reintroduce the old Provider Registry, Model Connection Port, ModelRef, Runtime capability map or policies hardcoded per specific model.
3. **Code fixes stay test-first.** Newly found regressions are pinned first with a unit test or E2E scenario, and only then is production code changed.
4. **Automated verification and real verification are kept apart.** Unit tests and type checks prove static contracts; official artifacts, real accounts and real upgrade data prove the system can go live, and the two cannot replace each other.
5. **A failure must have a clear owner.** A key test failure can only be fixed, or proven on the latest staging to be an existing baseline with a clear handling conclusion; it must not be silently ignored because it is intermittent, historical or temporarily hard to reproduce.
6. **Close out phase by phase.** Enter the next phase only after the previous phase has a stable result and evidence, to avoid losing an attributable baseline by merging staging, changing gates and investigating real account problems all at once.
7. **Do not widen the refactor scope.** Remote Provisioning, the ordinary task queue, the model selection lifecycle, `modelContextBudget.strategy` and new product capabilities are not part of this plan.

## 3. Phase A: merge the latest staging

### Goal

Absorb the product changes and infrastructure changes of the latest `origin/staging` into the current branch, forming the integration baseline used in common by all later tests and real verification.

### Main work

- Update the remote refs and confirm the commit differences on both sides.
- Merge the latest staging.
- Resolve text conflicts one by one per the current Provider Design, and do not replace semantic judgment by simply choosing either side.
- Re-check the protocol, auth, Session, Trajectory, Telemetry and UI files that were auto-merged but modified by both sides.
- Rescan the retired Provider/Model abstractions, old capability projections and specific model hardcodes, and confirm that staging did not bring the old chain back into production code.
- Run the type check, targeted unit tests and static checks that can quickly find integration breakage.

### Currently known semantic boundaries

- Host to Worker syncs only the Account Provider Config, and the full Local Provider Registry sync must not be restored.
- The cold-open telemetry newly added in staging may be kept, but it must not be used to restore the deleted `modelProviderService` UI dependency.
- Model facts newly added in staging must enter the existing Built-in Provider Config or Built-in Model Config Rules, and no separate remote or runtime fact source is created.

### Completion criteria

- The latest staging is in the current branch.
- All conflicts are resolved by design semantics and protected by tests.
- The merged workspace is clean and the fast gates pass.
- The old abstractions and specific model hardcodes are still zero.

## 4. Phase B: fill in automated tests and gates

### Goal

Make the automation system truly cover the core implementation of the Provider refactor, and block regressions in Core, Adapter, Bootstrap or the physical Built-in Config from entering the release process.

### Main work

- Add a permanent test that directly loads the real `config/provider/zcode-builtin.json` and walks through verifying the Provider members, Model Rule resolution and Effective Model Config integrity.
- Use the real Built-in Config to prove that the three paths of API Key, Account and Request Auth can enter the Adapter through the Resolver, Registry and ModelFactory.
- Audit how ordinary requests, Compact, Memory, Subagent and Off-Peak use the same Active Model, and add only the test breakpoints that are truly missing.
- Validate, and after manual review passes promote, the four key E2Es of Provider identity, Registry cold start, idle sub-Agent and candidate filtering.
- Run the targeted typecheck, tests and full regression of the packages related to the Provider refactor; environment problems are recorded separately and not expanded into a repo-wide infrastructure overhaul.

### Completion criteria

- The typecheck and key tests of the Provider refactor core packages can run stably in supported repo environments.
- All key suites on the latest integration tree pass.
- All remaining failures have reproducible evidence, a clear owner and a written handling conclusion.
- The integrity of the physical Built-in Config is protected by permanent tests and no longer relies on a manual script audit.

## 5. Phase C: complete real environment and release artifact verification

### Goal

Prove that real release artifacts, real accounts, the real server and real historical data work under the new architecture.

### Verification chain

```text
源码与 Built-in Config
        |
        +--> Desktop 正式制品（macOS / Windows / Linux）
        |
        +--> Standalone CLI / SEA
        |
        +--> Server / Remote bundle
        |
        v
安装与冷启动
        |
        v
真实 Provider / Account / Request Auth
        |
        v
模型请求、错误处理、Usage 与历史数据升级
```

### Main work

- Build and install the official artifacts of Desktop, Standalone CLI, Server and Remote.
- Verify that all artifacts can locate and load `zcode-builtin.json`.
- Use a real API Key Provider to verify configuration, connectivity checks and model requests.
- Use real Start Plan, Individual, Team and Off-Peak accounts to verify login, refresh, logout, account switching, dynamic Request Auth and server rejection behavior.
- Verify that ordinary requests, Compact, Memory, Subagent and idle tasks use the correct Provider, Model and access context.
- Use a real historical database to verify schema migration, historical Usage queries and the rollback boundary needed for release.
- Run the key Provider Desktop/CLI E2E.

### Completion criteria

- The official artifacts of supported platforms can all be installed, started and run model requests.
- The key paths of API Key and account-type Providers pass real server verification.
- The historical data upgrade result is correct, and the release and rollback boundary is clear.
- There is no Provider contract that holds only in unit test fixtures and cannot hold in real deployment.

## 6. Phase D: complete engineering and docs wrap-up

### Goal

Delete leftover structures that no longer have a real responsibility, so that the code, Feature Graph, Design, implementation records and release conclusion all describe the same system that has landed.

### Main work

- Clean up the Runtime shell that only wraps ModelFactory but still keeps an artificial start/dispose state.
- Clean up leftover naming such as `official` that has left the Provider Config domain.
- Update the deleted symbols, call chains and capability sources in the Feature Graph.
- Clearly mark the "current facts" that have become invalid in historical reviews, roadmaps and research as historical evidence, so they do not conflict with the done state.
- Fix formatting, unused exports, stale comments and other code hygiene problems.
- Make clear the compatibility version window, exit conditions and later deletion owner of the legacy importer.
- Summarize the final tests, real verification, known limitations and release risks into the Release Candidate acceptance record.

### Completion criteria

- Production code has no second set of Provider/Model business semantics or lifecycle kept only for the old architecture.
- The Feature Graph and the current Design are consistent with production code.
- Every Legacy boundary has a clear reason to exist and exit conditions.
- The final commit passes the full release gate, the workspace is clean, and the release evidence is reviewable.

## 7. Items confirmed not to be treated as problems

- The current Built-in Model Config does not set `support_pdf` or `support_audio` to `true`; this is a confirmed configuration fact and not an item for this plan to rule on.
- The legacy `modalities`, `supportsImages`, `supportsPdf` and `supportsVideo` may exist only at the one-time importer/reader boundary; as long as they do not re-enter the official Config, Registry or Runtime, they are not treated as a production dual track.
- Remote Provisioning and remote settings sync are independent product capabilities and not part of this Provider Refactor launch closeout.

## 8. Next steps

Phase A was completed per [`01-staging-integration.md`](./01-staging-integration.md). The permanent tests, Runtime
coverage audit and full regression of Phase B were completed per [`02-provider-automation-proof.md`](./02-provider-automation-proof.md); the fixture contract of the four key
E2Es has passed, but manual review is still needed, and the formal replay and Docker admission must still be completed in an environment with Xvfb or Docker.
Until this gate is done it is not passed off as formal coverage, and Phase C is not entered early.
