# Todo151: Independent Plan state, composer marker, Queue submission field fidelity, and save/recovery

Status: in progress. On 2026-09-15 the user approved completing the discussion and starting implementation. This item replaces the `prePlanMode` hotfix of Todo152 as a whole; the file name is kept for compatibility with existing references.

## Latest ruling

- The user permission is `mode: build | edit | yolo`, and Plan uses a separate `planEnabled: boolean`; the `auto` reserved inside the Runtime is not refactored along the way.
- Permission and Plan are independent; `yolo + Plan=true` is legal but still applies the existing planning tool restrictions. Approval only turns off Plan, and does not restore/rewrite the permission; the new chain no longer depends on `prePlanMode`.
- Plan and Goal stay mutually exclusive. Approval continues the current Turn, and does not automatically send a new user message.
- No visible history notice for entering/exiting Plan, and no new event type for such notices. The run state must still reach the client correctly through the existing config sync chain.
- The system prompt content, the MCS transport mode and the existing tool capability rules are unchanged; only the trigger basis of the existing planning/exit reminders is adjusted.

## UI and draft

- The selection menu still keeps four items: “计划” (Plan) pinned at the top, then a divider, then the three permissions (the existing order is kept among the permissions). The three permission options only change the permission; the “计划” item toggles by its checked state: when unchecked it turns Plan on, and when checked a second click turns Plan off; it does not override the permission and adds no separate permanent entry.
- The marker sits to the right of the permission, separated by an independent 12px tall vertical line, with a layout spacing of `gap-1` (4px) on both sides of the line; the icon and the English "Plan" / Chinese “计划” make up one button, reusing the ghost style, 28px height, font size and padding of the adjacent menu buttons. The text keeps using the `@xl/composer` container breakpoint, and is decided uniformly by the toolbar according to the actual space (permission collapses first, then the provider prefix, Computer and Plan): at narrow width only the icon is shown, and both the permission and Plan buttons are 28×28px squares (`size-7 p-0`); when the width is enough, auto width and left/right padding are restored and Plan / 计划 is shown, the whole button can always be closed and keeps its accessible name; both wide and narrow states use the toolbar's shared Tooltip, and hover or keyboard focus shows “关闭计划模式” / “Turn off Plan mode”. The button text and icon uniformly use the secondary foreground color (`text-foreground-subtle`), and keep that color on hover. By default a light bulb is shown, and on hover / keyboard focus it is replaced in place by a close icon, with no trailing cross appended; on touch the bulb is kept and clicking the whole button closes Plan. Closing only clears the draft Plan, and does not change the permission or start a model request. Follow DESIGN.md, themes and internationalization.
- `/plan` reuses the turn-on marker logic; the permission cycle shortcut cycles only the three permissions, and the mode support of other Agents is unaffected.
- The marker is not cleared by a successful submit, a Guide send or the end of a round. Only when the user actively clicks the cross, or the approval of this plan has been processed, is the matching marker closed.
- Reject / revision feedback does not modify the draft: if the original marker is there it is kept, and if the user already crossed it out it cannot be added back automatically. A general Runtime snapshot must not keep overwriting the draft.
- Body, attachments, model and permission are not cleaned by the approval. On 2026-09-15 the user explicitly accepted a simplification: when the previous approval result arrives for the first time it still closes the marker, even if Plan was selected again in between; the same tool result is applied only once.
- When the model really enters through EnterPlanMode, the draft marker of the matching session is turned on in a targeted way; the result is applied directly when it first arrives, and no longer collects an ignore tool list or associates a draft modification version. A general snapshot still does not keep overwriting the draft, and reject/feedback produces no marker transition.
- The menu Plan is an independent selected state, and only the three permissions under the divider are mutually exclusive single choices. The behavior of the old staging V4 hiding the EnterPlanMode tool row is kept, and history notices are not shown again just because of the existing “已开启 Plan Mode” (Plan Mode turned on) component.

## Submission and Runtime

```text
菜单选择权限／Plan 或点叉
  → 仅更新输入框草稿
  → 提交时冻结 mode + planEnabled
  → 普通消息／队列／Guide 实际消费
  → 分别应用 Runtime 权限与 Plan

接受计划 → Agent 处理批准 → Runtime Plan=false，mode 不变
                              → 同步清除对应草稿标记
                              → 继续当前 Turn
```

- A new Submission explicitly carries two values. `false` means off, and cannot be equated with a missing field; an old request missing the field is handled at the compatibility entry.
- Guide is not special: carrying true enters/stays in Plan, and carrying false exits/stays out of Plan. Clicking the cross does not change execution immediately; the close is applied only when a later submission is consumed.
- An already admitted queue item keeps the state at submit time, and is not rewritten by a later draft or approval result. Queue admission, consumption timing and ownership are unchanged, and operations already executed are not taken back.
- Submission, EnterPlanMode and ExitPlanMode use a unified Plan transition logic. The first permission decision and the re-validation after parameter changes both read it, to avoid yolo letting things through early; the original special cases such as MCP and memory files are kept.
- A Runtime state change and a draft change are two different things. Reject keeps the current behavior of ending this round without actively exiting Plan; revision feedback continues planning; neither writes the draft. An approval request not delivered / not processed cannot be claimed as approved; the marker is not cleared by waiting for a later model request or for the whole task to succeed.
- The existing full/short planning reminders switch to reading `planEnabled`; on a real exit the existing exit reminder is connected, covering Guide and tool exits, to avoid the permission being lifted while the model still works by the old planning instructions. The reminder content is unchanged.
- Matching changes to SessionModePort, the tool state transition return type, the Enter/ExitPlanMode return Schema, handlers and consumers; avoid the state having switched but being judged as failed by the old `mode=plan` return validation. Historical tool results are displayed compatibly, and old results are not rewritten.
- An old request is converted once at the admission boundary: an explicit planEnabled (including false) takes priority; with only an old mode=plan, Plan is turned on and the current base permission is kept; with only an old non-Plan mode, the permission is switched by the old semantics and Plan is turned off; if both are missing, the current execution state is fixed. Queue execution must not re-read the current state to guess a value.

## Queue submission field fidelity: included in this implementation

On 2026-09-15 the user confirmed: fixing the existing Queue field loss is part of this change, and is not left for a later fix.

- Root cause located: `onTurnSteerQueued()` in `product-projection.ts` builds the QueueItem by hand and omits `mode`, `modelSelection`, `sharedContextRefs` and `provenance`. The current QueueItem schema already reuses `ConversationInputIntent`, but the fields are optional, so the omission is not rejected by validation. Queue promotion execution then rebuilds the intent from the QueueItem, so submitted facts such as permission/model are lost; it does not only affect the queue display.

```text
Composer 固定本次提交
  → Command payload → Runtime intent → 待执行输入
  → QueueItem → 提升执行时的 intent → Runtime 应用
       全程保留同一份提交事实，不重新读取输入框
```

- Reuse the existing public input facts and the protocol adapter entry, and handle the intent to QueueItem conversion centrally; do not build another nested Submission protocol, and do not stuff the full sendText payload straight into the queue. The temporary `modelExecution` auth material does not enter the persisted queue.
- Pass through completely the existing model selection, permission, attachment / shared context references, provenance association and delivery / order information; fill in the provenance association in the reverse conversion. The newly added `planEnabled` must run through it too, keeping `false` explicitly, and a truthy check must not miss the close operation.
- Enqueue, in-place edit, reorder, and automatic and manual promotion execution all keep the submission fields the operation did not explicitly change. A queue edit that changes only the body must not clear the model / permission / Plan; the queue order, admission/consumption timing, command dedup and source ID semantics are unchanged.
- The Queue fix itself needs no database schema migration. Existing records missing fields go through the original compatibility handling, and the historical selection is not guessed back from the current draft; this is separate from the evaluation of the Plan save format of this item.
- A plain Guide verifies its original intent consumption path; when a Guide is requested but falls back to queueing, the Queue round trip is verified the same way. A fixed-execution-model task keeps restricting model switching, but must not thereby skip the permission/Plan state explicitly required to apply this time; the application boundary must be separated clearly rather than deleting the fixed model protection.

## Persistence: no batch migration of old data

The old baseline is fixed as `staging_backup @ 790884b1ce4b990583ab40625b5f283e2169eb36`. Verified: `prePlanMode` exists only in memory; the default `SessionModeChanged` is also an in-memory event, and not SQLite history that can be relied on. `session.permission.mode` is information written at creation, `local_setting` is a project preference, and App `tasks.mode/meta_json` is a task index snapshot; they must not be mixed up as the latest session state or the permission before entering.

- Old sessions are not scanned to backfill/rewrite, and no migration is added to convert old data; old formats are handled compatibly at the unified read entry, keeping old fields, old values and unknown content.
- Use the existing session_entry to save `runtime/execution_state`, with data `{mode, planEnabled}`; the two values are saved in the same record, and only the state the Runtime has applied is saved. It is written normally at creation / actual state change, and old sessions are not scanned to backfill at startup. session.permission keeps the original data; cold recovery and branch recovery are completed, and the task index or project preference is not used to overwrite the new-version session record.
- An old non-Plan mode can be converted to the same permission + Plan=false; an old Plan is converted to Plan=true, and the permission before entering is adopted only when it is reliable, and with no information build is used conservatively, not guessing full access. Project preferences / stale indexes cannot be taken unconditionally as the original permission.
- The new and old remote protocols cannot silently drop Plan and then execute; being compatible with old requests does not mean a new request may be ignored by an old executor. Rollback verification separates "old-version tasks/sessions are readable" from "the old version accurately recovers the new-version Plan": this change guarantees the former and the new-version recovery, does not additionally refactor the incomplete Plan cold recovery of the old version itself, and does not claim that new records let the old program understand an independent Plan. If the old read contract requires compatible writes, it is limited to the necessary scope to keep the content readable, with evidence kept.
- Session content / tasks should open under upgrade, rollback and re-upgrade, and must not error because of a missing new field; recovering facts the old version did not save is not demanded. If a new table / column is finally really needed, the structure migration is confirmed separately and synced with the database owner, and this item is not expanded on its own into an old data migration.
- The implementation boundary of this change is zero SQL schema migration and zero batch rewrite of history. session_input.payload, message/part JSON, the task index and the automatic task launch config stay compatible with the old mode=plan, and records do not become unreadable because the new enum dropped a value; new input saves the new fields normally. The Queue fidelity fix does not scan history to guess values.
- localStorage drafts and recent selections are made compatible separately: an old Plan draft of an existing task keeps the planning intent; an old Plan in the recent preference is not passed to another new task. A new task still defaults to Plan=false, and handles the lack of a reliable base permission conservatively; it must not clear the body or model along with it.

## Impact scope and invariants

- Draft initialization, save, switch / refresh, new-task warm-up and first-send transfer; ordinary send, queue, Guide; entries that reuse the new-task behavior such as share import.
- Shared types and runtime schema, command admission / input facts, config sync and snapshots, session recovery and branch recovery; the existing `snapshot.plan` is the to-do steps, and must not be reused as the mode switch.
- The two-way Goal mutual exclusion check; the CLI old Plan argument; Subagent permission declaration / inheritance; scheduled and idle task saving and launch arguments. The existing execution and fixed-model boundary of each entry is kept, and policy is not redone along the way.
- Desktop, local / remote workspace and phone shared-host semantics are consistent; the desktop-continuous and web-remote-replayable boundary is kept, and workspaceIdentity isolation, remoteSessionId routing and the Runtime queue authority are unchanged.
- Provider, model resolution policy, signing, usage and other Agent implementations are out of the change scope; model selection only fixes the Queue transmission loss, and does not re-rule the default value or the fixed model policy. A new task does not inherit Plan, and defaults to off; the permission keeps following the existing new-task rules.

## Acceptance and implementation order

1. First settle the JSON save / compatibility plan and update the official spec, the feature graph, the session case catalog and the coverage matrix; correct the old description in the feature graph that `/plan` switches mode first and then sends.
2. Write tests first: the real event projection of the Queue and the promotion execution round trip, asserting the model, mode, planEnabled (including false), attachments / context and provenance are not lost; cover in-place edit, reorder, automatic / manual promotion and Guide fallback. Regression: a yolo submitted while running, and executed after queueing, still checks tool permissions as yolo, and does not fall back to build because of a lost field.
3. Then cover the three permissions + Plan; approve, reject, feedback, actively crossing out; Guide true/false switching and the matching reminders / permissions; same-value idempotency; Plan being applied without depending on a model change, including fixed-execution-model tasks.
4. Cover new-task first send, warm-up, draft transfer, queue freezing, a late approval overriding the marker on first arrival while a repeated result is not applied again, old-format missing fields, cold recovery, branch recovery, rollback readability and permissions not being loosened.
5. Add desktop interaction E2E (including Plan pinned at top, the divider, the three permissions and the permission taking effect after queueing), touch / keyboard, themes / internationalization, and phone approval / reconnect verification; the system prompt is not changed for tests. Old data compatibility uses isolated fixtures, and does not touch the user's library.
6. After implementation do a unified review, run typecheck, lint, the architecture check and the related unit tests / E2E, record the actual results and the unverified environments, then commit.

Acceptance must cover both `yolo + Plan=false` correctly applying the permission after queueing, and `yolo + Plan=true` still having planning restrictions and plan approval; "yolo needs no approval" must not be generalized to Plan.

## Implementation record (2026-09-15, still in progress, not fully accepted)

Landed in the local workspace:

- Shared execution state resolution, permission and Plan separation, ordinary input / Guide consumption, and permission application on the fixed-model branch.
- Queue projection and promotion keep the model, permission, Plan (including false), shared context and provenance in the Submission.
- The Enter / Exit tools, first and repeated permission validation, and reminder triggers; the existing prompt body is not modified.
- The Composer four-item menu, independent marker, draft saving, and new tasks not inheriting Plan; a first version of the targeted sync of tool transitions.
- session_entry normal save / cold recovery, with no SQL schema change or batch backfill; the entry of a history branch and the reminder message use the same history state.
- When a Subagent inherits Plan it keeps the parent base permission, and does not change the existing branches of Explore and explicit permission declarations.
- The new Host and the actual CLI confirm the independent Plan capability, to avoid an old end stripping the field and then executing as full access.
- The mutual exclusion check for V4 Goal create / resume; implemented after adding a failing test.

Actual verification:

- Core related 9 files, 324 items passed (including the Guide, persistence, branch and Subagent execution of the real Runtime).
- Bootstrap related 5 files, 113 items passed (Queue and native commands).
- UI / draft / share / approval receipt / server capability check related 8 files, 55 items passed; shared parsing and transport tests also passed, and the counts overlap, so they are not summed into a total coverage.
- Root typecheck and the CLI contracts/core/bootstrap type checks passed; root lint 0 error, 42 warnings.
- The root lint excludes the CLI by default; oxlint was also run with a no-ignore config on the CLI files of this item, 0 error, and this cannot be taken as the full CLI lint being covered.
- architecture:check --changed has 0 violations, and git diff --check passed.
- A larger Core / Bootstrap suite was run, with other failures not yet all compared against HEAD; it cannot be claimed that all are baseline problems or that the full regression passed.
- Desktop E2E was added and attempted, but Electron exited when ChromeDriver established the session, and the test body has not run; it is not counted as passed. Phone, touch and reconnect were also not tested for real.

Before full acceptance this must still be done (the user's later request to push first and create an MR does not mean acceptance is complete):

1. The targeted draft sync has been simplified by the latest ruling (see the record below); recovery of tool notifications not received after a process restart still needs separate verification, and an ordinary Runtime state must not force-overwrite an existing draft.
2. Re-check the consistency between the old Goal control entry and the V4 mutual exclusion, and the permission boundary of old/new ends and rollback reads.
3. Complete the interaction acceptance for approve / reject / feedback / manual cross, Queue Guide permission actually taking effect, phone reconnect and so on; the currently added menu E2E alone cannot represent coverage of the whole chain.
4. E2E must be executed on the MacBook Pro; the earlier Electron startup failure came from the Linux workspace, not the Pro. It has now moved to an isolated copy on the Pro, and the record below states the scope of this run; the remaining interaction acceptance and full-failure attribution are still to be completed.

On 2026-09-15 the user asked to push first and create a new MR: deliver as a review draft, keeping the not-fully-accepted status of this item. Other changes the user already had before the work started are kept, and the implementation of this item is not marked as a complete delivery.

### Draft sync simplification and Pro verification (2026-09-15)

- As confirmed by the user, `ignoredPlanToolCallIds`, the message window tool ID collection and the related hook parameters were deleted.
- The new tool transition assigns `planEnabled` directly; `lastPlanTransitionId` is kept, and a repeated snapshot of the same result is no longer applied.
- Verified that the first arrival of enter / exit overrides a manual re-selection, that re-enabling after an approval is not cleared again by the same replay, and that no transition leaves the draft unchanged; 4 files 23 items passed.
- typecheck, lint (0 error, 42 warnings), the E2E type check, the approval fixture check and the architecture check passed.
- E2E moved to an isolated copy `/Users/dev/Desktop/projects/Z.AI/todo151-pro.hGJ5yI/repo` on the dedicated MacBook Pro (Darwin); the original workspace of the Pro and real user data are not used.
- The actual approval case adds assertions on the Plan marker change before and after enter / approve and on yolo being unchanged. The Pro completed dependency installation, the CLI and Electron builds, and actually ran the test body.
- Rerun investigation and fixed test synchronization: the Plan marker update completes before the DropdownMenu close animation, so the test must wait for the old menu to unmount before opening; the seed session title request is sent asynchronously, and the request count of an empty `/plan` must first wait for that title request. Neither changes product logic or prompts.
- The final Pro run `desktop-e2e-20260915070056792-p63678-7820fb061f2b3987`: 3 specs, 6 items all passed (independent marker / permission / cross 1 item, tool enter and approve sync 1 item, `/plan` 4 items), using real Electron and CLI with model fixture replay, and does not represent verification against online provider requests.
- Before pushing, the affected unit tests had their old assertions completed: the draft compatible read should be split into the base mode and planEnabled, an ordinary submit explicitly carries false, and a `/plan` submit carries true; the menu test is changed to verify the Dropdown permission single choice, the independent Plan check and focus restoration, and no longer mocks the removed old component. Product code and old-format fixtures are not changed.
- Artifacts are in `packages/desktop/.e2e-artifacts/desktop-e2e-20260915070056792-p63678-7820fb061f2b3987/` of the above Pro copy. Only this simplification and these 6 interactions are confirmed, and Todo151 as a whole is still not fully accepted; phone reconnect, the full Queue / Guide and so on are still to be added, and pushing the MR does not mean these items have passed.
