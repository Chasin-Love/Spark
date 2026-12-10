# Todo128: Provider Start Contract and Off-Peak Eligibility Refresh Fix

> Status: **local implementation and review passed; real-device acceptance pending until the whole batch is done**. On 2026-09-11 the start/read contract and the off-peak eligibility refresh were unified; browser-controlled service verification is not treated as equal to real Air plan acceptance.
>
> Scope: the Provider lifecycle interface, the consumers of return values, and the refresh and concurrency control of the off-peak task eligibility check.
>
> Related: [Todo11 Runtime composition boundary draft](./todo-11-provider-runtime-composition-boundary-cleanup.md), [Todo127 online release](./todo-127-builtin-online-release.md). This Todo does not enable the shell deletion, renaming and owner reorganization in Todo11 that are not yet ruled on; it does not implement the online download and Account/Built-in alignment plan of Todo127.

## 1. Background and review evidence

A user reported that Air already has a Team Plan, but "创建闲时任务" (Create off-peak task) on the automations page is still disabled, with the notice "仅限 coding plan 用户使用" (Coding plan users only).

A read-only investigation of Air's settings, logs and installation package on 2026-09-11 confirmed:

- The current selection is a BigModel Team Plan; account, organization, project IDs and credentials are not saved in this document.
- The Air log `~/.spark/v2/logs/2026-09-11.log` records at 23:01:21 (original log time) that the BigModel Team Plan is `availability: available / entitled: true / current: true`, and the BigModel off-peak Provider is also `entitled: true`.
- The Host code in the Air installation package matches the repository: the off-peak `resolveAccountProvider()` filters Coding Plan Providers from the return value of `await providerRuntime.start()`, and that Runtime caches the first start Promise and the first snapshot.
- Air was not restarted, its account config was not modified, no real off-peak task was created, and the full running memory was not read; the log and the in-package code prove that the account update and the defective implementation exist, and this round of investigation must not be written up as an end-to-end acceptance after the fix.

The problematic form first appeared in commit `90b2cf83ceb9f25af7fd32315a390729d83f22a8`, titled `refactor(provider): unify provider config and registry`; author time 2026-08-20 18:43:17 +08:00, commit time 2026-08-21 11:17:22 +08:00. The `start()` in that same commit already cached the first return value. `bec05c983c1159126c10fbfcf578da73f85248a2` on 2026-08-31 only lifted the resolver closure to the outer layer for shared use by the off-peak service and Host dispatch, and cannot be treated as the first introduction based on the current-line blame.

During the review, local isolated verification was done with the real classes and Store, with data in a temporary directory and no real network requests:

```text
ProviderRuntime 首次启动：account-old
Account 更新并等待 Registry.refresh 完成：account-new
再次 runtime.start()：仍是 account-old，且与首次返回对象 ===
registryService.getSnapshot() / registryService.start()：account-new

NodeProviderConfigRuntime：Personal 更新完成后，start() 仍返回首次对象；
configService.read() 已返回新的 Personal revision。

闲时 Store：旧请求 A 尚未完成 → 新请求 B 返回 Team Plan supported=true
          → A 后返回 supported=false → Store 被覆盖回 false
```

These are fault isolation evidence, not regression cases already added to the repository. Formal tests must be added first at implementation time.

## 2. Confirmed rulings and scope

1. The four Provider `start()` methods are unified as `Promise<void>`, responsible only for starting and waiting for the first readiness.
2. Business data is read explicitly from Config/Registry, and the first state must not be kept long-term through the start Promise.
3. Off-peak eligibility is rechecked after the Registry completes the relevant update, and the manual refresh on the page also includes the full eligibility check.
4. Page initialization, connection changes and manual refresh share the check coordination logic; stale results and stale errors must not overwrite the current state.
5. Keep the existing plan, credential, quota and model executability rules; do not solve the problem by loosening eligibility.
6. **Do not change the Composer**. For the earlier discussion about the scheduled-task Session and the Composer draft, the user has clearly said "not for now", and it must not be smuggled into the implementation.
7. Do not change the persistence schema, add config files or data tables, or change the account connection selection structure, the request authentication protocol or the existing model selection.

## 3. Modified interfaces and read boundaries (layer by layer)

### 3.1 Lifecycle interface

| Object | Result of a repeated call today | Confirmed result |
| --- | --- | --- |
| `ProviderRuntime.start()` | Cached first Registry snapshot | `Promise<void>` |
| `NodeProviderConfigRuntime.start()` | Cached first Config snapshot | `Promise<void>` |
| `ProviderRegistryService.start()` | The current completed Registry snapshot | `Promise<void>` |
| `NodeProviderRegistryRuntime.start()` | Forwards the underlying Registry snapshot | `Promise<void>` |

`ProviderConfigRuntime.start()` in Services is a forwarding wrapper of the Node Config Runtime, and must also change to `Promise<void>` in sync.

Keep start de-duplication, the existing failure retry, the first-load order, change subscriptions and full resource release. Do not re-initialize, register listeners or trigger a network refresh just to make every `start()` return new data. The ready callback types of the related Facades should express "only wait for readiness", and no longer loosen the constraint with `Promise<unknown>`.

### 3.2 Data reads and refresh

```text
await start()                    仅等待首次就绪
      |
      +--> configService.read()          读取当前配置
      `--> registryService.getSnapshot() 读取当前已完成的派生快照

Account / Config 变化
      |
Registry 重算并发布新快照
      |
现有变更通知 → 消费者读取当前状态
```

"Current snapshot" means the most recent **completed** Registry update, and does not promise to wait for an in-progress account network request. `start()` completing also does not mean later Account refreshes are complete; flows that need to wait for a refresh to be applied keep using the explicit refresh-complete/notification boundary.

Keep the current Config/Registry as the only source of truth, and do not add a second "latest Provider state" cache. The explicit refresh duty of `refresh()` is not merged into `start()`.

### 3.3 All consumers of the return value

| Call site | Current use | Implementation requirement |
| --- | --- | --- |
| Off-peak `resolveAccountProvider()` in `packages/services/src/node.ts` | Keeps filtering plan Providers from the snapshot returned by `start()` | Read the current Registry after waiting for start; keep the unique current connection, entitlement, model and authentication constraints |
| Startup log in the same file | Records the startup config version and the Provider count | Read the Registry explicitly after startup completes |
| `packages/provider-node/src/provider-registry-runtime.ts` | When the Account Source is not initialized, builds a default unavailable snapshot from Config | After waiting for Config to start, read the needed config from `configService.read()` |
| `packages/services/src/model-provider/providerRuntime.ts` | Caches and returns the Registry start result to the outside | Cache the readiness Promise, and no longer return a business snapshot |
| `apps/spark-cli/packages/bootstrap/src/app/process-provider-registry-runtime.ts` | Saves the Node Registry Runtime start result as an outer `snapshot` | Read the startup snapshot explicitly for the necessary one-time log, and do not use that property for continuous state reads |
| `apps/spark-cli/packages/bootstrap/src/zcode-protocol-entrypoint.ts` | Uses the above `snapshot` to write the startup log | Adapt together with the previous item; at runtime keep using the Registry service |
| Tests and wrapper layers | Return and assert the startup snapshot | Change to wait for startup and then assert through the read interface; update the return types in sync |

The Provider settings, model selection, official MCP, Bot, Wiki, Git commit message generation, Agent startup preparation and config distribution entries that were checked use independent services or only wait for readiness; they must not be mistaken as all having the old-snapshot fault. The execution surface of CLI Prompt/TUI uses the Registry service, and the production consumer of the outer startup `snapshot` is currently the Protocol startup log. Run a reference check again before implementation, to avoid missing new calls added later.

## 4. Off-peak eligibility refresh chain (layer by layer)

### 4.1 Trigger timing

Today `AutomationsSection` initializes when the page opens and rechecks when the family/connection selection in Settings changes; it does not recheck on the basis of an Account update being applied to the Registry. The manual refresh currently refreshes only the task list and the ticket quota, and misses the plan eligibility.

Target chain:

```text
切换账号连接
      |
旧资格失效，创建入口等待确认
      |
Account 刷新完成 → Registry 更新完成并通知
      |
重新检查当前套餐及请求凭据
      |
资格通过 → 查询取号额度 → 提交同一代有效结果给页面
资格不通过/失败 → 保持现有禁止创建规则
```

- Opening the page still does one full check.
- Reuse the existing Provider change notification, and trigger the eligibility check only after confirming the relevant Registry update is complete; a Settings change must not be treated as account resolution being complete.
- The manual refresh order is the eligibility check, then the ticket quota check when necessary; the task list refresh can run independently.
- Check the same coordination boundary for the other off-peak entries sharing the Store (including `OffPeakNewTaskEntry`), to prevent repeated mounting from creating a second set of checks.
- Do not add timed polling or arbitrary delays to wait for the Account state. Do not create a new Agent/Host for the eligibility check, and do not make the page the owner of account facts.

### 4.2 Concurrency and stale results

The single-run concurrency de-duplication of the current `initialize()` cannot cover `refreshCodingPlanSupport()` and the quota request. Coordinate them uniformly at implementation:

1. When a new connection/Provider change arrives during a check, mark the old check as stale and record that a recheck is needed; avoid concurrent duplicate requests to the same eligibility and quota endpoints.
2. When the in-flight check ends, handle the latest pending check state; merged changes must not drop the last recheck.
3. Old success, old failure and old cleanup logic must not rewrite the Store state of a newer generation.
4. Plan eligibility and ticket quota must belong to the same valid check; results from different connections or different checks must not be stitched together.
5. Keep the existing guard that "the current selection is consistent with the returned support snapshot"; do not restore creation by clearing the user's connection selection, falling back to a personal plan, and so on.

## 5. Implementation order and verification

1. First update the related current specs and add formal unit tests/E2E; this Todo is the confirmed basis for implementation, and the factual descriptions of Design V2 are updated as the code lands.
2. The four lifecycle interfaces and the forwarding wrappers uniformly return `void`; adapt the read points, logs and tests.
3. Off-peak resolution reads the current Registry; add the update-complete notification and the manual refresh.
4. Unify the eligibility/quota check coordination, and add protection for stale success and failure results.
5. Run targeted verification and the architecture, type and Lint gates, then verify the real Team Plan scenario on Air, and commit after recording the result.

| Scenario | Result that must be proved |
| --- | --- |
| Start interface | The four interfaces and the forwarding wrappers return `Promise<void>`; concurrent first access does not create resources twice, and failure and dispose behavior do not regress |
| Account / Personal update after start | An explicit read returns the updated state; recovery must not depend on restarting the process |
| No plan → BigModel Team Plan | After the Registry update completes the entry recovers automatically, without leaving and re-entering the page |
| Cold start with an existing Team Plan | Even if the first account resolution is slow, it converges to the correct eligibility after the update completes |
| Team Plan switched away / logged out | The old eligibility becomes invalid, and cannot be re-opened by an old success result |
| Rapid connection switching | Deliberately invert the request completion order; neither old success nor old failure may overwrite the new state |
| Manual refresh | Re-resolve the plan and credentials; query the quota only when eligibility passes |
| Multiple off-peak entries mounted together | Checks are de-duplicated, later changes can still trigger the necessary recheck, and repeated requests do not make the quota endpoints interfere with each other |
| Execution and other consumers | Off-peak eligibility, ticket fetching and dispatch keep sharing the current connection authentication; model selection, Provider settings, config distribution and Agent startup work normally |

APP interaction fixes must have a matching E2E. Cover at least the BigModel Team Plan, and cover the existing Z.ai/personal plan rules through layered cases; do a real-account runtime recheck on Air, and handle the real create/execute actions and evidence per the user authorization and E2E rules at implementation time, without writing a pure mock result up as real service success.

Cross-client invariants: the separate Registry of Host/Worker, the remote workspace identity isolation and account distribution are unchanged; mobile reuses shared-host, does not change the desktop continuous / mobile replayable message flow, and does not widen the original remote support scope of off-peak tasks.

Run the baseline freshness check before implementation and align to the actual development baseline; at the time of this review the local staging was 5 commits behind origin/staging, and the reviewed related implementation is the same as that remote reference, and this fact cannot replace the check at the start of later work. Run architecture, typecheck, lint and the related unit tests/E2E as the repository requires, and record unverified parts honestly.

## 6. Current delivery and remaining work

- Done: the four start methods and the forwarding layers are uniformly void, consumers read Config/Registry explicitly; the Facade ready types are tightened; the CLI startup log is adapted.
- Done: the Store serializes the eligibility/quota check and commits within the same generation, and old success/errors are discarded; the two entries share a Hook, driven by completed ProviderSettings revisions, connection changes and manual actions, with duplicate keys de-duplicated. No new polling, cache fact source or Composer change.
- Spec/impact matrix: [todo-128-impact-and-cases.md](./todo-128-impact-and-cases.md). Design V2 and the off-peak spec are synced.
- Red first then green: the start return value cases and 4 Store race cases all failed on the old implementation; after the fix 70 items in 7 files pass; 10 Bootstrap items pass. Covered: retry/de-duplication/dispose after a start failure, explicit reads after Personal/Account updates, late old eligibility/quota and errors, two entries, manual refresh.
- Browser pending: real Snapshot + Hook + Store + creation gate, controlled Host RPC, 1 item passes, verifying cold start not ready→Team notification recovery, disabled after logout, manual recheck after the silent backend recovers, disabled on a current error and notification recovery; the two entries make only one eligibility/quota call pair each time. This is not an installation package/real backend acceptance.
- Gates: root typecheck, Bootstrap typecheck, root lint (0 errors) and architecture (0 violations) pass. CLI target file lint has no errors. Graph integrity had 4 dangling edges before and this change adds 0; the modified seeds exist, the Codegraph tool is unavailable, and dep:refs/exact references were used to recheck.
- review: no change to account selection, validity rules, Ticket authentication/binding or data formats. Incidentally fixed two outdated test preconditions from Todo124/130 earlier this round (an unauthorized test Provider, the source of hidden fields in manual mode), without loosening product validation just to make tests pass.
- Pending whole-batch acceptance: Air is currently reachable over SSH, but this code has not been installed/run there and the real Team button has not been rechecked. Keep this item untested; do not modify real accounts, create Tickets or count the behavior of the old package as the new implementation passing.
