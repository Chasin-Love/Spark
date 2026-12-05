# Off-Peak Task implementation notes

> A maintainer-facing implementation map. Product posture and decisions live in `spec.md` / `decisions.md` / `tech-design.md` (the source of truth);
> this doc only records "where the code lives and how it is wired". Pattern: a one-shot background task under the Automations system (D28).

## The whole pipeline at a glance

```
创建表单(OffPeakEditView) ──RPC──▶ IOffPeakTaskService.createTask
                                      │ 取号 POST /ticket（成功才落库）
                                      ▼
                            off_peak_tasks(sqlite, OffPeakTaskRepo)
                                      │ history_deleted_at 仅控制 History 可见性
                                      ▲                    │
        offPeakTaskSync 轮询 /ticket/status 写回 schedulable/位次   │ scheduler tick 认领 schedulable=1
                                      │                    ▼
                                      │        offpeak-dispatch-request ──▶ main ──▶ host OffPeakRun
                                      │                                              │ createTask/resume + sendPrompt
                                      │                                              │  (idle Selection + modelExecution, D33/M4)
                                      │                                              ▼
                                      │                              agent loop ──▶ idle plan provider
                                      │                                              │  POST /off-peak/anthropic/v1/messages
                                      │                                              ▼
                                      │                                   网关(真实/进程内 mock)
                                      │   400/3102 票过期 ◀──────────────────────────┘
                                      │        │ host 识别标记 → handleTicketExpiredDuringRun
                                      └────────┘   同 task_id 重取号 → resume 同 session 续跑
                              终态 → markTerminal → settle 核销 outbox → 系统通知
```

## Key files

| Layer | File | Responsibility |
| --------- | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Types/protocol | `packages/shared/src/off-peak-types.ts` | Seven-state domain types, error flag constants, `OFF_PEAK_PROVIDER_ID` |
|           | `packages/shared/src/channels.ts` + `validation.ts` | `OffPeakRun`/`OffPeakRunResult`/`OffPeakSchedulerWakeRequest` message pair; V4 `sendText.modelExecution` (D33/M4) |
| Storage | `packages/services/src/session/offPeakTaskRepo.ts` | `off_peak_tasks` DDL + state-machine guards; `history_deleted_at` compat migration and local History hiding |
| Service | `offPeakServerClient.ts` | availability/take-ticket/batch-status/settle, four interfaces; each request resolves the selected credential snapshot once and injects Team org/project in pairs (messages do not go through here) |
|           | `offPeakMockGateway.ts` | In-process mock gateway (`SPARK_OFFPEAK_MOCK=1`); `resolveUpstream` returning null falls back to fixed responses |
|           | `offPeakTaskService.ts` | Orchestration: create-take/cancel/Pause-Continue/delete/edit/Delete history + offPeakTaskSync polling promotion + settlement + 3102 resume |
|           | `offPeakRuntimeModel.ts` | selected Coding Plan classification and credential snapshot + single-request Request Auth construction + origin/mock upstream resolution |
|           | `offPeakTask.ts` | `IOffPeakTaskService` descriptor (renderer RPC surface; exposes only redacted Coding Plan support to the UI) |
| Scheduling | `packages/desktop/src/scheduler/index.ts` | offPeak tick: claims schedulable dispatches, starts recoverInterrupted, reports active counts |
|           | `packages/desktop/src/main/desktopCronScheduler.ts` + `index.ts` | Dispatch routing, result forwarding, keep-awake powerSaveBlocker |
| host | `packages/desktop/src/host/index.ts` | OffPeakRun handling: createTask/resume + idle Selection/`modelExecution` injection + terminal-state writeback + 3102 resume |
| Adapter | `apps/spark-cli/packages/adapters/src/model/offpeak-retry.ts` | 429/3105 queue exemption with unlimited probing budget + 400/3102 resume flag (idle plan provider only) |
|           | `apps/spark-cli/.../commands/handlers/session-flow.ts` + `prompt-turn.ts` | execution-scoped Selection/Request Auth entering Core; does not modify Session Selection or enter the normal Queue (D33/M4) |
| UI | `packages/ui/src/settings/{AutomationsSection,OffPeakEditView,OffPeakTaskList,OffPeakHistoryTab}.tsx` | Three Tabs/local project creation/list cards/History/gray-rollout and subscription gating |
|           | `packages/ui/src/store/offPeakTaskStore.ts` | zustand store (list/gray/CRUD/10s polling; selected-connection support; availability snapshot controls quota graying and due-time recheck) |
|           | `packages/ui/src/hooks/useOffPeakTaskNotifications.ts` | Completion/failure system notifications; permission/elicitation handled by the normal session notification chain |

## In-session creation (D49, v2)

```
用户会话 turn ──模型 tool_use OffPeakCreate/OffPeakList──▶ core/tool/handlers/off-peak.ts
      │  （offPeakTurn 拒 Create；automationTurn 放行=组合玩法 D49-3）
      ▼
bootstrap/zcode-protocol/offpeak-port.ts（activeOffPeakTaskId 递归拒；无标题冻结/无绑定检查）
      │ requestClient offPeak/create|list
      ▼
services sparkAgentService offPeak/* handler（缺省解析：yolo / allowed_models 末位 / 最高档；
      │  model 白名单预校；workspace 闭包注入）──▶ OffPeakTaskService.createTask（同表单链路）
      ▼
成功输出 → ConversationTurnGroup 轮尾静态卡（月亮+标题+位次快照+「去到闲时任务」）
      → onOpenAutomationsMain(offPeakTaskId,"idle") → AutomationsSection offpeak- 前缀分流
      → offpeak-edit 视图（queued/paused 可编辑，running/终态 readOnly）
```

| Layer | File | Responsibility |
| --- | --- | --- |
| contracts | `apps/spark-cli/packages/contracts/src/tools/off-peak.ts` + `interfaces/off-peak.port.ts` | Tool schema (title/prompt required, permissionMode/model/thoughtLevel optional) and the OffPeakPort discriminated union |
| core | `core/src/tool/handlers/off-peak.ts`, `runtime/methods/turn-loop-state.ts` (isOffPeakCreateRestrictedTurn + OFF_PEAK_MUTATION_TOOL_NAMES) | handler final rejection boundary + three turn signals; registration gate `includeOffPeak = Boolean(deps.offPeakPort)` |
| bootstrap | `zcode-protocol/offpeak-port.ts`, `server-operations.ts` (port injected only when offPeakToolEnabled), `zcode-protocol-v4/commands/prompt-turn.ts` (activeOffPeakTaskId + denylist) | Protocol bridge and turn identity maintenance; flag default no-injection = fail-closed |
| services | `zcodeAgentService.ts` (offPeak/create|list handler, offPeakToolEnabled delivery+compat, default resolution), `automationToolPolicy.ts` (OFF_PEAK_MUTATION_TOOL_NAMES standalone constant), `node.ts` (forward-reference holder injection) | host-side orchestration; **OffPeakCreate is never mixed into any copy of AUTOMATION_MUTATION_TOOL_NAMES** |
| host | `packages/desktop/src/host/index.ts` dispatches `toolDenylist: ["CronCreate","OffPeakCreate"]` | D45+D49-2 symmetric main landing point |
| UI | `ui/src/ToolCallBlocks/renderers/offpeak-create.tsx`, `v4/ConversationTurnGroup.tsx` (resolveOffPeakTurnCards), `settings/AutomationsSection.tsx` (resolveOffPeakDetailNavigation) | Static turn-tail card and idle tab edit navigation |

## Billing boundary (D33, the easiest pitfall)

idle plan uses a hidden Built-in Provider and the standard Model execution chain; Session Selection always stays the user's own:

- Before first dispatch creates a session, it reads the workspace default view via `workspace/readState(preferWorkspaceDefaults=true)`, snapshots the full `providerId/modelId` in the order `defaultModel` → `lastUsed` → `settings.model.current`, and passes it explicitly to `createTask`; reading the active session's runtime model is forbidden, as is falling back to `available[0]` or the provider registry's lexicographic first entry at the OffPeak layer. The old catalog's current comes from the same-source bootstrap of normal `session/create`. The OffPeak form model is still used only for idle plan turns.
- The dispatched `sendPrompt` carries the exact idle Model Selection and a minimal `modelExecution`; Registry/ModelFactory creates the current Loop's Active Model, and Request Auth binds only this execution.
- Zero persistence: no writes to Session Selection, Config, Registry View, CLI record, workspace catalog, or the normal Queue, and no modelChange notification is produced.
- Result: after the run session reaches a terminal state, chat and busy interjections create the user model after the current turn goes terminal, via their own normal Submission and Session Selection; there is no switch-back timing.
- Permission boundary (D44): confirmations go only through the normal session, and the Off-Peak task stays `running`; if approval/rejection happens
  in the current automatic turn, it still uses the same idle Active Model. There is no Off-Peak-specific Review state, duplicate notification,
  or "continuing will use your own plan quota" prompt. The reserved `awaiting_approval` value from old databases is migrated to running at init.

Dispatch errors are routed by recoverability: missing user model, missing idle plan model, or missing JWT/Coding Plan Key is
`permanent`; the scheduler marks the task `failed` directly and stops backoff; network, Agent-lifecycle, and other unknown errors
stay `transient`. Rationale: deterministic configuration errors do not self-heal on retry, while the old logic kept consuming ready tickets and made the
UI show "Waiting for idle compute" forever.

## Coding Plan navigation, support, and credential boundaries (D40/D41)

```text
settings selected family/mode/key
              |
              v
exact connection classifier ──> registry/Team runtime-key helper
              |
              v
OffPeakCredentialSnapshot { metadata, jwt, codingPlanApiKey }
       |                 |                         |
       v                 v                         v
UI 脱敏 support    ticket 四接口请求头       modelExecution.requestAuth
```

- Supported: ZAI personal Coding Plan, BigModel personal Coding Plan, BigModel Team project connections.
- Rejected: Start Plan, API Key mode, nothing selected, active OAuth provider inconsistent with the selected family,
  disabled/stale connection, missing JWT, or selection/login identity changing mid-resolution.
- The ticket client's single request resolves the snapshot once; availability/take/status/settle and the host auto turn use the same
  resolver. Team connections take `${apiKey}.${secretKey}` via the provider registry's existing Team runtime-key projection;
  assembling secrets manually or falling back to a personal key on failure is forbidden.
- The UI never reads secrets. The New Task home template reads only id/enabled/systemDisabledReason from existing provider snapshots to decide whether it
  holds any Coding Plan; with a plan but no provider selected, it allows entering the form with the draft. The Automations create entry and form submission
  still save and validate the redacted support metadata, confirming the current family/mode/selected key matches the metadata; they do not
  scan or auto-select other credentials because home navigation was relaxed.

## Local demo / joint debugging

```bash
SPARK_OFFPEAK_MOCK=1 mise run dev:desktop           # 进程内 mock 网关点亮全流程
# 可调时序（演示 3h 续跑用小值）：
SPARK_OFFPEAK_MOCK_READY_DELAY_MS=3000 SPARK_OFFPEAK_MOCK_ACTIVE_MS=30000 \
SPARK_OFFPEAK_MOCK_QUEUE_429_COUNT=2 ...
```

In mock mode gray rollout is force-enabled (`resolveOffPeakClientConfig`), and `resolveUpstream` only proxies the current selected Coding Plan;
when that connection is unavailable it falls back to fixed responses and never scans other cached providers. To switch joint debugging to the real server: delete
`SPARK_OFFPEAK_MOCK` and traffic goes to the spark API origin.

UI acceptance uses the current window's open local workspace as Project candidates. Phone `/remote` does not expose
Automations; desktop remote workspaces do not expose Idle-time. Do not add
`remoteSessionId` to the task protocol for selecting remote projects; this creation capability is explicitly local-only.

## Server-side items to align (tech-design §7.8)

Add Retry-After docs for 429/3105, actual take quota values, queued 429 must not carry `x-should-retry:false`, client/configs needs Authorization when gray rollout hits by account, and the `next_poll_after` unit (client implements seconds).

## Testing

- Unit tests: `packages/services/test/offPeak*.test.ts` (repo/service/client+gateway/gray config), `apps/spark-cli/packages/adapters/tests/offpeak-retry.test.ts`, `apps/spark-cli/packages/bootstrap/tests/offpeak-turn-model-overlay.test.ts`
- End-to-end integration: `packages/services/test/offPeakE2eIntegration.test.ts` (full pipeline real run, covering OP02/04/07 service-layer mechanisms)
- WDIO GUI E2E (OP01-06): coverage matrix registered as planned, depends on the desktop build
