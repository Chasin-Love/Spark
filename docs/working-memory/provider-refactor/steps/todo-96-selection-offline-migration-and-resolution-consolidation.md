# Todo 96: Model Selection offline migration and effective selection resolution consolidation

> Status: implementation closed out; 2026-09-09. Offline migration, original-intent restore protection and target dispatch are done; the last explicit Subagent wiring was completed by Todo99 through the Worker-local public resolution and DI, with Pro execution evidence, and no longer waits for the old Host RPC option ruling. For the original process see the [execution record](../research/todo94-97-execution-and-review.md), and for follow-up see the [Todo99 ledger](../research/todo99-implementation-review.md). Residual cross-client verification is handed over to Todo102 as a whole, and an all-client pass is not claimed.
> Core ruling: except for idle tasks, the migration of an old Selection does not depend on the current connection, login, entitlement or Provider model config. Migration saves the original intent; current availability and the account mapping are obtained uniformly through `getView({ selection })`, which returns the View and effectiveSelection. A temporary Provider anomaly must not break the original selection, especially in the SSH remote scenario.

> Later ruling: [Todo 97](todo-97-subagent-markdown-in-place-migration-and-legacy-read-audit.md) changes the Subagent Markdown in the user data directory to migrate in place in the formally kept original `model` / `thoughtLevel` fields, replacing this document's old restriction of "Markdown is not rewritten automatically" (Markdown 不自动重写) for the user directory; projects, plugins and all other sources are never migrated or written back automatically. Unreleased intermediate formats get no compatibility, old fields are for migration use only, and the whole Selection migration chain gets a dedicated re-review. The "current field first" in this document applies only to the final official format, and must not be used to keep the Markdown `modelSelection` intermediate state. Wiring effective selection into execution is still this Todo's responsibility.

## 1. New ruling and scope

- The old BigModel / Z.ai Coding Plan is fixed to migrate to the **same-domain Individual Provider**, and identity is no longer decided by the current personal/Team connection at migration time. Individual is only the deterministic landing point of the old intent, and does not mean the historical request used a personal plan, nor does it activate or switch the account connection.
- Later, the existing effective selection resolution maps it to the current Account Provider's same model and same level; no separate Provider substitution mechanism is created, and Registry validation does not quietly replace the Provider.
- A model or level that is currently not selectable does not stop the old intent from migrating in; the temporary effective result may still be empty or lack a level.
- Migration and Provider/Ticket binding of idle tasks are excluded this round, and are not mechanically migrated to a personal plan.
- No two logical Selection options Account / Off-Peak are added; that discussion is shelved. No new Selection persistence format or storage version is added to complete this item.
- New-format records already written empty by the old implementation are not repaired automatically, and the current field is not overwritten again from the old file. If existing corrupted data needs recovery, the exact scope is confirmed separately.

This Todo amends the ruling "migrate the old Coding Plan depending on the current signed-in connection" in §3.2/§4 of [Todo 72](todo-72-legacy-builtin-provider-and-model-selection-migration.md); it keeps the public resolution, original-intent protection and target Host authority of [Todo 87](todo-87-selection-view-unified-resolution.md) and fills in the entries; it connects to the history recovery and Subagent boundary of [Todo 88](todo-88-provider-audit-regression-repair.md). Old documents describe earlier rulings/implementations, and this plan must not be marked as implemented.

## 2. Current problems investigated

| Entry/boundary | Current fact | Handling in this item |
| --- | --- | --- |
| Shared old identity conversion | the old Coding Plan branch of `legacy-model-provider-identity.ts` depends on `currentAccountAccess` | change to a deterministic mapping, and remove the account context that serves only migration |
| Host assembly | `readMigrationAccountAccess` in `node.ts` goes through account settings preparation and the login identity; an old Team missing an organization may also indirectly wait for an OAuth query | Selection migration no longer takes this chain; separate connection migration and real authentication are kept |
| Session | after format/identity migration, the `create-app.ts` recovery path validates the original Selection directly and returns empty on failure | the original intent must reach the public resolution and must not be dropped before the entry; runtime binding is still validated strictly |
| Scheduled tasks | the old column import does not check the model list, but the old Built-in callback still depends on the account; SQL NULL keeps the retry boundary | pure import, keep current-field-first and CAS; the current effective result is used for the original first dispatch boundary |
| Bot | an old string must hit the current candidate list; a structured selection with the same content is not required to. After the first import writes v3 the old file is no longer read | delete the candidate list gate, so an explicit intent that is temporarily unavailable is not permanently lost |
| Wiki/Subagent storage | the old account ID is converted through a Host callback; when it cannot be determined the old intent may be kept | switch to pure conversion; actual execution wiring is verified separately per section 5 |

Evidence of the read-only investigation: pure functions/in-memory SQLite and an injected resolver reproduced the old Coding Plan changing with the current connection, the old string selection being lost when the Bot candidates are empty, and Automation importing without checking the old model/level once identity is confirmed. No writes were made to real user data; these are reproductions of the status quo, not the implementation acceptance of this Todo.

## 3. Migration layer: convert only determined old facts

| Input identity | Fixed output |
| --- | --- |
| `builtin:bigmodel-coding-plan` | `account:bigmodel-individual-coding-plan` |
| `builtin:zai-coding-plan` | `account:zai-individual-coding-plan` |
| `builtin:bigmodel` / `builtin:zai` | keep `bigmodel-api` / `zai-api` |
| old Start Plan IDs of both domains | keep the matching `account:<family>-start-plan` |
| official current IDs, explicit custom Provider IDs | kept as is, and the current Provider need not exist |
| IDs that cannot be decoded, cannot be identified, or are retired with no counterpart | keep the existing unbound/incomplete boundary, do not guess a Provider, do not fall back to the default |

1. Keep the model ID as is; carry over only the determinable reasoning level from a genuinely old format. A level must not be deleted or defaulted because the current config does not support it.
2. Migration must not read the current account connection, login identity, entitlement, Registry, Selection View or model candidates; reading old records and the static identity mapping is allowed.
3. Cancel the migration entry's dependency on the full `ZCodeAccountAccess`; static conversion does not wait for login, network, remote connectivity or Provider initialization.
4. Keep format validation. Illegal JSON and wrong field types are not a "temporarily unavailable model", and this item must not loosen parsing to swallow all of them.
5. An existing current field wins, an explicit clear is not revived, and a bad new value is not repaired from the old field next to it. An explicit old `builtin:*` identity is still recognized by the established upgrade boundary even when stored in a structured field.
6. Migration is idempotent, keeping the established rollback boundary of old files/fields and the existing CAS/transaction protection; history messages are not rewritten in bulk, and no continuous dual write of old and new is maintained.
7. The current API/Team connection settings migration, OAuth queries and the credential request itself are not canceled. Only their dependency on Selection format/identity conversion is removed.

## 4. Public resolution and the three kinds of state

```text
旧记录
  |
  v
离线格式 / 确定性身份迁移
  |
  v
持久原 Selection / 用户最新草稿 ---------------- 保留原意图
  |
  + 目标 Host 当前已应用的配置与账号事实
  v
getView({ selection })
  +--> 候选 View
  `--> effectiveSelection / selectionIssue ------- 临时可用性
               |
               v
        接纳 / 首次派发，固定具体选择
               |
               v
        ModelFactory / Registry 最终校验 -------- 执行权威
```

- Account mapping, clearing an unavailable model, and clearing only the level for an unavailable level all reuse the existing public resolution semantics. An ordinary Provider does not gain same-name matching across Providers because of this; a missing model does not take the first item, and an invalid level does not fill in the highest level.
- Remove duplicated availability checks and early clearing in the recovery/display entries, and do not delete only the validation while still losing the original input. The original intent must be passed through to `getView` in full.
- The final Model build validation and the runtime binding protection are kept; it is forbidden to push an invalid original selection straight into the Runtime for the sake of "unification" (统一).
- Reading, refreshing and failing do not write the original intent empty. When saving unrelated fields such as text and title, a temporarily empty effectiveSelection must not overwrite the original selection along with it.
- Actively clearing/changing the selection in the Composer only changes the current draft intent and re-resolves at once by the new draft; the Session's formal selection/Recent must not be written back merely because of a menu click or a View update.
- Only when the next send is accepted is the formal selection/Recent updated by the effective selection actually submitted that time; it does not wait for model generation to finish. An unsent or failed submission does not overwrite the previous formal selection. A cleared draft that is not yet complete must not automatically fill in a default model and submit.
- Cross-restart persistence of the draft itself is another layer: this item does not incidentally delete the existing Draft saving mechanism; even when a draft is saved, only the user's draft intent may be saved, a temporarily empty effectiveSelection must not replace it, and the formal session selection must not be updated because of it.
- The settings page and scheduled task/Bot/Subagent config editing still persist at their own explicit save/submit actions, and are not forcibly changed to "wait for sending a message" (等待发送消息). After a successful submit, the write-back checks that the original intent and scope were not replaced by later edits; no global automatic write-back mechanism is added.
- The long-term config of a scheduled task changes only at the original explicit edit-and-save boundary; this run freezes at the original first dispatch boundary. A fixed run, the Active Model and history requests are not reinterpreted.
- "Migration incomplete / original intent unavailable" does not equal "never specified a model"; the latter keeps the original default/inheritance rules, and the former must not silently enter default execution.

## 5. Per-entry implementation list (shared resolution, no shared save side effects)

| Level / entry | Shared points, change seeds | Display/intent and submit landing | Kept boundary |
| --- | --- | --- | --- |
| Must change: Session/Composer | Agent `model-selection-migration.ts`, `create-app.ts`, the Host return chain, `SessionPane` and the shared View hook | clear/change only changes the draft; formal selection/Recent updates after the send is accepted, and Draft persistence is handled separately | the original selection is not lost because the Runtime cannot bind for now; concurrent edits win over late results |
| Must change: Automation | `automationSelectionMigration.ts`, `automationRepo.ts`, `automationModelSelection.ts`, the shared selection control of the edit page | the old column imports into the current column; long-term config and per-run are separated | the first dispatch consumes the effective result, and does not re-resolve a frozen run |
| Must change: Bot | `storageMigration.ts`, `bots/repo.ts`, `botsService.ts`, selection interaction | Config/State each use v3 storage; the effective result is used only for the owning interaction/execution | empty candidates do not erase a decoded intent, and a disconnected remote does not adopt local state |
| Must change: Wiki | `repoWikiStorage.ts`, Wiki generation selection resolution and the shared control | reading keeps the intent, and new generation uses the effective result | does not change body/output budget (Todo 94); the one-time on-disk migration of old files is continued by Todo97 §8, and later reads do not write back |
| Must change, wired separately: Subagent | `subagentsService.ts`, Agent profile initialization, the explicit model start path | the built-in override/Markdown original intent is separated from the actual model of this subtask | cannot change only the settings page; an unspecified model inherits the parent task, and Markdown is not rewritten automatically |
| Check: Recent/Default/other drafts | existing Readers, save paths after calling the public resolution | the original preference/draft owner | handle only old formats that actually exist, do not build a new migrator from a shared type, and do not change brand-new default behavior |
| Excluded: idle | the existing Off-Peak dedicated resolver, Repo, Ticket | keep the original flow | no cross-domain rebinding, ticket swapping or applying the ordinary Coding Plan migration |

**Extra boundary for Subagent:** the current explicit model is validated independently inside the Agent, and does not already call Host `getView`. After uniform migration to Individual, the current Team scenario must be able to get the correct effective result, and this cannot be treated as done by "deleting a redundant check" (删除冗余检查). First find the reusable Host/Agent wiring point; if an App–Agent protocol must be added or extended, submit the concrete contract for the user's ruling, then implement. No other account resolution may be added inside the Agent, and UI support must not be declared as backend support. While this item is unresolved, all-entry unification cannot be marked complete.

## 6. Key protections for SSH / Web

```text
SSH 断开 / Provider 尚未同步 / 账号状态异常
        |
        +--> 旧数据仍可做纯迁移，原意图保留
        `--> 目标 View 未就绪或有效结果不完整，不执行

目标 Host 恢复 / 配置事件到达
        |
        v
以保留的原 Selection 再次调用公共读取
        |
        v
恢复当前有效结果，而不是依赖已被写空的值
```

- UI/backend consume the target Host's authoritative result, and do not use the local Provider to fill in for a disconnected remote; offline migration also does not actively establish an SSH connection.
- View not ready/read error is kept separate from ready but unselectable, reusing the public hook notification and recovery mechanism, and adding no polling, infinite wait or pre-send synchronization barrier.
- Keep the isolation of `workspaceIdentity?.trim() || workspacePath` and the remoteSessionId boundary. A local path and different remotes with the same path must not cross selections.
- Desktop continuous, phone web-remote replayable and shared-host attachment are unchanged; this item does not redo message recovery or cross-Host scheduling.

## 7. Acceptance cases and execution order

| Case | Condition / action | Must prove | Evidence |
| --- | --- | --- | --- |
| SM96-01 | the same old selection migrated under signed-out, personal, Team, Start, another account domain and empty Provider config | the new Selection is byte-level equivalent; account/Registry/network dependencies were not called | parameterized pure conversion, importer unit tests |
| SM96-02 | the old Coding Plan is fixed to migrate to Individual, and the current Team has the same model/level | `getView` yields the Team's effective selection; Individual need not be available | public resolution, Session recovery integration and UI E2E |
| SM96-03 | the Provider/model is temporarily missing or the level is unsupported, read and save other content, then restore the config | the original intent is kept; the effective result is left empty by layer and can be recovered again; no default execution | before/after storage comparison, UI/service tests |
| SM96-04 | Bot first import with empty candidates; using an old string / a structured selection respectively | the explicit Provider/model/level are all kept to v3 and not lost on restart; the old file is unchanged | Bot file import/restart tests |
| SM96-05 | scheduled task, Wiki, Bot reading and dispatch; an existing frozen run | reading produces no selection write-back; each submit boundary is correct; frozen records do not change | per-business integration, representative interaction E2E |
| SM96-06 | SSH disconnected, config not yet synced, recovery after an account failure; the local side has different models | migration does not wait for SSH or borrow from local; the original record is unchanged, and can be re-resolved after recovery | isolated remote fixture, protocol/storage and the actual effective selection |
| SM96-07 | the new field exists, explicit clear, corrupted field; the user changes the selection during migration | old fields are not read back and no default is guessed; CAS/transactions do not overwrite new edits | storage concurrency/priority tests |
| SM96-08 | explicit Subagent with the old Coding Plan, currently Team; also test an unspecified model | actual Agent execution uses the unified effective result; inheritance behavior is kept | Agent integration added after the wiring option ruling, not replaced by a settings page test |
| SM96-09 | existing idle tasks, Tickets, history requests | this round did not change identity/tickets/run records | diff review and existing regression |
| SM96-10 | Composer change/clear without sending, submit failure, then a successful send; edit the draft again in between | clicks and failures do not update the formal selection/Recent; only on accepted success is the actual selection saved, a late result does not overwrite the new draft; Draft saving is not mixed with the formal selection | draft/Session/Recent layering assertions and interaction E2E |

1. Update the related fact specs and the superseded clauses of Todo 72/87/88, keeping the history trail of rulings; record the Subagent wiring option. UI/API/storage add no logical options shelved last round.
2. First write tests where pure migration does not depend on the current environment, then change the shared conversion and each caller, and delete the Bot list validation.
3. Check along each entry's "original input -> View -> effective result -> save/execute", and consolidate duplicated logic after adding tests. All Registry validation must not be deleted wholesale.
4. Wire in Subagent (rule first if a protocol change is needed); after checking, remove migration callbacks, parameters and RPCs that truly have no consumer. Check references before cleanup, and do not keep half a backend behavior just to delete an RPC.
5. In the implementation phase use the matching AGENTS, UI DESIGN and E2E skills; update the Session coverage catalog/matrix, and run `pnpm typecheck`, `pnpm lint`, the related unit tests and the MacBook Pro E2E. Use isolated old data/mock accounts, and do no destructive verification on real user data.
6. Re-review data write-back, remote identity isolation and the selection actually used by requests a second time. Record passed, not run, environment failures and items awaiting ruling, and mark complete after the commit.

## 8. Execution and ruling record

| Item | Current status | Close-out requirement |
| --- | --- | --- |
| Unified offline migration and the fixed Individual landing point | implemented, targeted regression passes | replaces the old current-account binding rule, and all importer results are environment-independent |
| Public View resolution and original-intent protection | implemented, explicit Subagent completed by Todo99 | delete duplicated rules, keep the final execution validation and normal save boundaries |
| Bot first import depending on candidates | fixed and verified | the new-format file no longer freezes a temporarily unavailable state as empty |
| Explicit Subagent execution wiring | Todo99 completed and verified | Worker-local public Facade/DI; explicit resolution, implicit inheritance and internal override stay frozen, and the old per-request Host RPC proposal is not adopted |
| Idle tasks / logical Account, Off-Peak options | excluded | not implemented incidentally |
| Recovery of new-format records already written empty | excluded, ruled separately if needed | the old file is not re-imported automatically |
| Unit/integration/Pro E2E/second review | core passes, later explicit Subagent evidence is in Todo99 | real SSH/phone residual verification is handed to Todo102, and is no longer an independent todo of this Todo |

The impact surface analysis follows the model-selection seed of feature-boundary-planner and the existing call chain. There is currently no codegraph tool, so the investigation used targeted code reading and in-memory reproduction, and a full call graph verification is not claimed. The feature graph only adds a reference to this plan, and does not rewrite the plan as an implemented invariant; after formal implementation, sync [Selection State](../design/interaction/selection-state.md) and the related coverage documents. The level rename compatibility of Todo 95 remains a separate task, and model levels are not changed incidentally in this item.
