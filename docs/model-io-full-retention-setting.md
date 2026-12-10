# ModelIO full retention setting

## Status

- This doc defines the product and implementation boundaries of the ModelIO full-retention toggle in Settings.
- This is an app-global diagnostic preference, not part of conversation/session recovery state.
- Off by default; historical `setting.json` files without this field are treated as off.

## User semantics

Settings / Agent capabilities / Behavior and tools provides a "Fully retain model I/O" toggle:

- Off: keep the current bounded mode. Production keeps at most 3 session files and resets a single session after 64 MiB; dev resets a single session after 256 MiB; request messages use `full` / `delta` / `tail` compression, and production trims repeated large fields.
- On: starting from the next model attempt, write complete records, do not evict old session files, do not reset by per-session capacity, do not generate `delta` / `tail`, and skip production field trimming.
- Toggling never rewrites, restores, or deletes existing records. After turning it off again, the bounded policy resumes from the next write.
- Once enabled, prompts, tool input/result, and model output are saved in full; this setting only changes the retention policy, never the security redaction boundary.
- Credential redaction of headers and Anthropic request metadata is a security boundary that no mode can turn off.

## State and sync chain

```text
Settings Switch
  |
  | ISettingService.update({ modelIoFullRetentionEnabled })
  v
~/.spark/v2/setting.json                    authoritative app preference
  |
  +--> current Local Host ------------------+
  |                                         |
  +--> active Remote/Bot Host --------------+ App runtime preference sync
                                            |
                                            v
                              workspace/updateModelIoPreferences
                                            |
                                            v
                              workspace-scoped zcode-cli process
                                            |
                          +-----------------+-----------------+
                          |                                   |
                    resident apps                      future apps
                    update adapter                     inherit snapshot
                          |                                   |
                          +-----------------+-----------------+
                                            v
                                  ModelIO write boundary
```

Sync constraints:

- Local, SSH, WSL, Docker, and Server remote all use the same global preference of the desktop app; a remote workspace does not read its own remote `setting.json` as the authoritative value.
- The Host caches the latest preference and re-sends it after a workspace CLI is created or restarted, before session work is allowed.
- The new protocol method is method-not-found compatible with old CLIs: the setting still persists and old CLIs keep bounded mode; it must not affect the existing AskUserQuestion preference sync.
- Phone `/remote` still attaches to the existing Host/CLI, adds no independent runtime, and does not change the `desktop-continuous` / `web-remote-replayable` delivery semantics.

## Writer behavior

```text
write model_io record
  |
  v
sanitize headers / request metadata       always
  |
  +-- fullRetention = true --> append complete sanitized record
  |
  `-- fullRetention = false
         |
         +--> production duplicate-field pruning
         +--> full / delta / tail compaction
         +--> session-count rotation
         `--> per-session size reset
```

The toggle value is snapshotted at the start of a model attempt; when a toggle happens mid-request, the current attempt keeps its starting mode and the next attempt takes effect, avoiding uncertain semantics inside one record.

## Impact Brief

### Feature Summary

| Field | Value |
| --- | --- |
| Developer intent | Add an off-by-default ModelIO full-retention toggle |
| Capability | ModelIO diagnostics retention |
| Change layer | presentation / draft-default / commit-effect / persistence |
| Operating mode | planning |
| Primary seeds | `AgentBehaviorSectionContent`, `appSettingsSchema`, `syncAppRuntimePreferences`, `AiSdkModelAdapter`, `writeModelIODebugRecord` |
| Out of scope | conversation content, task snapshot, queue, stream replay, ModelIO reading UI, log export policy |

### UI Surface Matrix

| User scenario | UI entry | Shared implementation | Display/draft owner | Default/inherit source | Validation/gating | Commit action | Authority/persistence | Mode boundary | Must remain isolated from |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Retain the complete model diagnostic trace | Settings / Agent capabilities / Behavior and tools | `AgentBehaviorSectionContent` + `Switch` | `useSettings` shared snapshot | `appSettingsSchema` default `false` | boolean schema | `ISettingService.update` + runtime preference sync | `~/.spark/v2/setting.json` + active CLI runtime snapshot | desktop/web UI shared; local/remote Host sync | conversation/session recovery, provider config, log redaction |

### Shared And Divergent Behavior

| Concern | Shared across surfaces | Deliberately different | Why it matters for this change |
| --- | --- | --- | --- |
| UI/component | reuse SettingsRow/Switch | no second entry point | avoid multiple draft owners |
| Default/inheritance | all workspaces read the app-global default false | old CLIs without hot-sync keep bounded | stay backward compatible |
| Commit effect | both local and remote active CLIs receive the preference | standalone CLI has no UI and keeps the default false | do not expand the CLI config contract |
| Persistence/recovery | the app setting persists | never enters the session/task snapshot | avoid diagnostic preferences polluting recovery state |

### Feature Relationships

| Rank | From | Semantic edge | To | Condition | Why inspect it | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| must-inspect | Settings switch | persists-to | App settings | always | default value compatible with history | `validationAppSettings.ts`, `settingService.ts` |
| must-inspect | App settings | syncs-to | active local/remote CLI | active workspace | toggles must take effect immediately | `useSettingService.ts`, `zcodeAgentService.ts`, `botRemoteWorkspaceBridge.ts` |
| must-inspect | CLI preference | controls | ModelIO writer | every model attempt | defines the full and bounded branches | `runner.ts`, `runner-debug.ts` |
| should-inspect | full retention | increases | retained diagnostic volume | enabled | redaction cannot be disabled | `runner-debug-redaction.ts`, i18n copy |
| invariant-only | full retention | must-not-mutate | conversation delivery/recovery | all modes | only diagnostic persistence changes | architecture docs |
| evidence-only | capability | covered-by | schema/UI/protocol/adapter tests | implementation | proves the end-to-end boundary | listed tests below |

### State Owners And Commit Sinks

| State/fact | Draft/display owner | Authoritative owner | Commit command/service | Persistence/cache | Evidence |
| --- | --- | --- | --- | --- | --- |
| User choice | Settings React snapshot | `ISettingService` | `update()` | `setting.json` | UI/service tests |
| Active CLI preference | Host latest preference snapshot | workspace CLI protocol context | `workspace/updateModelIoPreferences` | process memory only | protocol/service tests |
| Per-write mode | `AiSdkModelAdapter` | adapter attempt snapshot | runner input | none | adapter tests |

### Must-Preserve Invariants

| Invariant | Surfaces/modes | Proof needed | Evidence |
| --- | --- | --- | --- |
| Default-off fully preserves the old bounded behavior | all | existing rotation/size/delta tests continue passing | adapters tests |
| Credential redaction always on | full + bounded | full record headers remain redacted | adapters tests |
| Dormant workspaces are not started | local/remote | runtime preference sync only targets active clients | service implementation/tests |
| Desktop/mobile delivery unchanged | continuous/replayable | no realtime schema/state change | static boundary review |

### Codegraph Evidence

| Seed | Query | Direct callers / key path | Depth | Interpretation |
| --- | --- | --- | --- | --- |
| repository root | settings/runtime/modelIO impact | codegraph index unavailable; used focused `rg` fallback | 0 | graph drift must be checked by text/type/test evidence |
| `AgentBehaviorSectionContent` | callers | `SettingsPage` | 1 | single UI entry |
| `syncAppRuntimePreferences` | callers | Root/useSettings/Bot remote bridge | 2 | local and remote runtime sync owner |
| `writeModelIODebugRecord` | callers | generate/stream recorder | 2 | single persistence boundary |

### Graph Drift And Delta

The current graph has no ModelIO retention capability. Before implementation, add the capability, Settings surface, Host/CLI sync service, ModelIO JSONL persistence, test evidence, and their semantic edges; the codegraph is not indexed, so seed validity is verified through `rg`, typecheck, and tests.

## Case Planning

### Boundary Decisions

| Boundary | Decision | Includes | Excludes / prunes | Source |
| --- | --- | --- | --- | --- |
| Full-retention definition | forbid all automatic deletion, reset, delta/tail, and production field trimming | complete request/response diagnostic fields | security redaction | user intent + security invariant |
| Effective scope | app-global, synced immediately to active local/remote CLIs | future and resident apps | standalone CLI UI | app settings architecture |
| Historical handling | no backfill, no rewriting | future attempts | restoring evicted data | append-only boundary |
| conversation E2E | none added | schema/UI/protocol/adapter integration tests | session state matrix | no conversation behavior change |

### Candidate And Accepted Cases

| Case ID | Setup | Action | Assertions | Evidence layers |
| --- | --- | --- | --- | --- |
| MIO-FR-01 | empty historical settings | load settings | switch/default is false | schema |
| MIO-FR-02 | bounded production writer | write multiple sessions and growing context | max 3 files; delta/tail and size reset unchanged | adapter/files |
| MIO-FR-03 | full retention enabled | write multiple sessions and repeated context | all files remain; each record is full; production duplicate fields remain | adapter/files |
| MIO-FR-04 | full retention enabled with oversized session file | append next record | existing file is not reset and no `modelIOReset` marker is emitted | adapter/files |
| MIO-FR-05 | active local/remote services | toggle switch | setting persists, active Host ACKs, cross-window payload includes full snapshot | UI/service/protocol |
| MIO-FR-06 | full retention record contains credentials in headers | write record | sensitive headers remain `[redacted]` | adapter/files |

### Pruning Decisions

| Decision ID | Pruned combinations | Guard/invariant | Product reason | Representative coverage |
| --- | --- | --- | --- | --- |
| MIO-PR-01 | session phase × queue × delivery kind | writer mode does not read or write these states | avoid false conversation coupling | static review |
| MIO-PR-02 | provider/model Cartesian product | retention branch is provider-neutral after record construction | one generate/stream representative is sufficient | adapter unit tests |
| MIO-PR-03 | theme × locale × viewport screenshots | standard SettingsRow/Switch only, no new layout primitive | bilingual copy + component render test | UI unit test |
