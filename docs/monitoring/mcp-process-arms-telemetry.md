# MCP Process ARMS Observability

## Status

- Scope: the MCP connection pool / stdio transport inside the Agent, Spark Protocol dynamic notifications, Host forwarding and Desktop main ARMS reporting.
- Change layer: `commit-effect` (adds low-frequency, side-channel runtime observation).
- Does not change MCP connection, tool call, session recycle, desktop continuous or mobile replayable delivery semantics.

## Goals

The lifecycle keeps three kinds of ARMS events; for resource events see the migration note below:

| Event | Trigger | Question it answers |
| -------------------------- | -------------------------------------- | ------------------------------------- |
| `perf_mcp_process_start` | a formal stdio MCP finished connecting and `tools/list` | how many times each MCP starts successfully, the crash-rate denominator |
| `perf_mcp_process_crash` | a connected stdio MCP exited unexpectedly | which MCP crashed, exit characteristics and uptime |
| `perf_mcp_session_startup` | a session's first MCP startup snapshot is collected | per-session configured, connected, process and failed counts |

HTTP/SSE MCP has no local OS subprocess, sends no process start/crash or resource samples, but does enter
`perf_mcp_session_startup.configured_count/connected_count/failed_count`。

## Safe identifiers

- `mcp_source`: three classes by runtime distribution channel: MCP declared by built-in host MCP and the Spark Official Marketplace
  (`spark-plugins-official`, including Builtin Plugin and CDN Plugin) is uniformly
  `builtin`; MCP declared by Personal Source / Inline Plugin is `plugin`; ordinary MCP config from the user, project, etc. is
  `custom`. The Plugin runtime namespace only expresses the tool namespace, and the distribution channel cannot be inferred from
  `plugin:<pluginName>:<serverName>` alone; the Plugin loader must attach runtime-only provenance after public config validation, and the public config schema does not accept that field.
  
- `mcp_id`: stable within the current installation for the same kind of MCP. The built-in `node_repl` uses the public ID
  `builtin:node_repl`; a Spark Official Marketplace Plugin uses the public manifest identity
  `builtin:<pluginName>:<serverKey>`; Personal Source Plugin and user-configured MCP keep using the device-salt HMAC
  hashed `plugin:<digest>` / `custom:<digest>`. Each `:` segment of a public ID only keeps
  `[A-Za-z0-9._~-]`, and other UTF-8 bytes use uppercase `%HH` encoding, so it is readable, reversible and never sends control characters directly
  into ARMS.
- `mcp_instance_id`: a random ID generated on each formal stdio connection success; a reconnect produces a new ID.
- Except the Spark Official Marketplace's public `<pluginName>:<serverKey>` identity, uploading a raw server
  name to ARMS is forbidden; command, args, cwd, workspace identity/path, env, header, stderr and PID are always forbidden.
- Local structured logs record `mcp_id`, `mcp_instance_id` together with the original server name / PID for reverse lookup.

## Event contract

### `perf_mcp_process_start`

- `group=stability`，`value=1`。
- Fields: `mcp_id`, `mcp_instance_id`, `mcp_source`, `mcp_isolation`,
  `runtime_surface`、`platform`、`arch`。
- Sent once only after the final session transport connects successfully and completes `tools/list`. Version-negotiation probes do not send it.

### `perf_mcp_process_crash`

- `group=stability`，`value=1`。
- Fields: reuses the start identifiers, adding `exit_code`, `signal`, `uptime_ms`,
  `affected_session_count`。
- Sent once only for a stdio instance that already sent start. Deliberate disconnect, session close, idle recycle and
  app quit/update are not crashes.
- MCP process crash rate:

  ```text
  distinct crash.mcp_instance_id / distinct start.mcp_instance_id
  ```

### `perf_mcp_session_startup`

- `group=stability`，`value=process_count`。
- At most once per session lease carrying a `session_id`.
- Fields: `session_id`, `configured_count`, `connected_count`, `process_count`,
  `failed_count`, `runtime_surface`. `failed_count` is the count not successfully connected at the first snapshot,
  including `failed` / `connecting` / `untrusted` and other non-connected states, so it always satisfies
  `configured_count = connected_count + failed_count`。
- `process_count` is the number of connected stdio MCP connections the session holds at that time. A workspace-shared
  MCP counts 1 in every session using it, and no attempt is made to force-assign the shared process to the first session.

### Resource event migration (08)

MCP CPU / memory sampling and `perf_process_window` (`process_role=mcp`) are unified in
[all-process CPU / memory monitoring instrumentation](./process-resource-telemetry.md); the old events stopped being sent from v3.12.1.
The orphan criteria below are kept only as tracker-internal facts and add no ARMS resource attributes; the old CLI's `memory` notification is dropped in main.

## Suspected-orphan criteria

```text
pool owner count == 0
AND continuous owner-free duration > 60 seconds
AND OS resource sampling still observes the process
=> orphan_suspected = true
```

- The threshold is strictly "over 60 seconds"; exactly 60 seconds is still false.
- The pool's existing 30-second idle grace is a normal recycle window and is not flagged.
- Non-session leases like `protocol-settings` are still owners, and must not be judged orphans just because `owner_session_count=0`
  .
- The first version can only find suspected orphans still held by a live CLI tracker. After the CLI itself crashes,
  OS orphans fully detached from the tracker need a Desktop/Host system scan, out of scope here.

## Data flow and multi-platform boundary

```text
MCP adapter / pool
  -> process-scoped McpTelemetryTracker
  -> process/mcpTelemetry strict notification
  -> SparkAgentService dynamic event
  -> trusted Desktop Host relay
  -> Host parentPort strict response
  -> Desktop main ARMS sendCustom

mobile / renderer conversation attachment ---------------- X
task snapshot / queue / replay / owner command ------------ X
```

- local/remote CLI both sample inside the real execution machine; Desktop main only does the final ARMS submission.
- mobile `/remote` reuses the existing Host/CLI and does not subscribe, cache or replay MCP telemetry.
- Any sampling, schema, RPC, parentPort or `sendCustom` failure only drops the current event,
  without blocking the MCP/session/Agent lifecycle.

## Feature Impact Brief

### Feature Summary

| Field            | Value                                                                                 |
| ---------------- | ------------------------------------------------------------------------------------- |
| Developer intent | report MCP process start, crash, per-session counts; the resource contract is maintained by the all-process spec |
| Capability       | `capability.data-observability` + MCP runtime                                         |
| Change layer     | `commit-effect`                                                                       |
| Operating mode   | implemented                                                                           |
| Primary seeds    | MCP adapter/pool、Protocol notification、Agent service、Host parentPort、Desktop ARMS |
| Out of scope | UI, MCP connection semantics, tool calls, persistence, global scanning of true OS orphans |

### UI Surface Matrix

| User scenario   | UI entry | Shared implementation       | Display/draft owner | Default/inherit source | Validation/gating | Commit action     | Authority/persistence             | Mode boundary                       | Must remain isolated from              |
| --------------- | -------- | --------------------------- | ------------------- | ---------------------- | ----------------- | ----------------- | --------------------------------- | ----------------------------------- | -------------------------------------- |
| Online MCP observability | none | CLI tracker -> Host -> main | none | 5min / 60s constants | strict schemas | ARMS `sendCustom` | live process/pool; no persistence | local/remote; desktop reporter only | UI, conversation stream, mobile replay |

### Feature Relationships

| Rank           | From                | Semantic edge                  | To                    | Condition      | Why inspect it               | Evidence                       |
| -------------- | ------------------- | ------------------------------ | --------------------- | -------------- | ---------------------------- | ------------------------------ |
| must-inspect   | MCP adapter         | emits lifecycle/resource facts | process tracker       | stdio          | PID/exit/memory authority    | adapter code                   |
| must-inspect   | MCP pool            | emits ownership/session counts | process tracker       | all leases     | sharing/orphan authority     | pool code                      |
| must-inspect   | CLI notification    | forwards strict facts          | Desktop main          | local/remote   | ARMS owner boundary          | CLI resource telemetry pattern |
| invariant-only | MCP telemetry       | must remain separate from      | conversation delivery | desktop/mobile | no replay/snapshot pollution | architecture docs              |
| evidence-only  | MCP/telemetry tests | covers                         | event contract        | all            | behavior proof               | focused unit/integration tests |

### State Owners And Commit Sinks

| State/fact           | Draft/display owner | Authoritative owner       | Commit command/service | Persistence/cache   | Evidence          |
| -------------------- | ------------------- | ------------------------- | ---------------------- | ------------------- | ----------------- |
| MCP process instance | none                | stdio transport + tracker | lifecycle event        | process memory only | adapter           |
| session owners       | none                | connection pool refs      | tracker owner update   | process memory only | pool              |
| ARMS payload         | none                | Desktop main reporter     | `sendCustom`           | ARMS backend        | Desktop telemetry |

### Must-Preserve Invariants

1. Sampling and reporting failures do not affect MCP/session/Agent.
2. Deliberate recycle does not count as crash, and probes do not count as start/crash.
3. No raw MCP names, commands, paths, credentials, stderr or PIDs are uploaded.
4. workspace-shared processes are counted by owner lease, without fabricating a single session owner.
5. Desktop main/relay hold no MCP business state; mobile does not double-report.
6. Spark Official Marketplace Builtin/CDN Plugin MCP and the host `node_repl` are all aggregated as
   `mcp_source=builtin`; Personal Source / Inline Plugin MCP keeps being aggregated as `plugin`,
   and the same `plugin:` runtime namespace must not blur the two channels.

### Codegraph Evidence

The current environment has no codegraph tool; traced to depth 2 by exact symbol text:

| Seed                                  | Direct callers / key path                        | Depth | Interpretation            |
| ------------------------------------- | ------------------------------------------------ | ----- | ------------------------- |
| `createMcpAdapterConnectionPool`      | protocol entrypoint -> session lease             | 2     | process tracker owner     |
| `NodeMcpAdapter.openServerConnection` | pool adapter -> stdio transport                  | 2     | start/crash/PID authority |
| `createForgeProcessResourceSampler`   | protocol notification -> service -> Host -> main | 2     | forwarding pattern        |

### Graph Drift / Delta

- the feature graph's `capability.data-observability` has registered this spec, `createMcpTelemetryTracker`
  and `reportMcpTelemetryToArms` as two code seeds, see
  `.agents/skills/feature-boundary-planner/references/forge-feature-graph.yaml`。
- Three lifecycle event kinds are currently kept; CPU / memory sampling and resource attributes follow the all-process spec.
  Suspected orphans over 60 seconds are kept only as tracker-internal facts.

## Case Planning

### Clarification Log

| Round | User answer                         | Boundary fixed                               |
| ----- | ----------------------------------- | -------------------------------------------- |
| 2 | need to locate a specific MCP | public ID + anonymous device-stable ID + random instance ID |
| 3 | add orphan detection, conservatively over 60 seconds | `unowned_ms > 60_000` and OS still alive |
| 4 | MCP from the Spark Official Marketplace all counts as built-in source | Builtin/CDN Plugin are both `mcp_source=builtin` |
| 5 | built-in source MCP is not anonymized | official Plugins use the public canonical `mcp_id` |

### Boundary Decisions

| Boundary          | Decision                                  | Includes                            | Excludes / prunes                    | Source      |
| ----------------- | ----------------------------------------- | ----------------------------------- | ------------------------------------ | ----------- |
| crash denominator | successful connected stdio instance       | start + unexpected close            | probe/connect failure/expected close | user + code |
| session count     | one first snapshot per session lease      | configured/connected/process/failed | per-server event fan-out             | user        |
| orphan            | no pool owner for >60s and still observed | tracker-only suspected orphan       | CLI-death OS sweep                   | user        |

### Accepted Cases

| Case ID      | Setup                                                    | Action                   | Assertions                                                                      | Evidence layers         | E2E status          |
| ------------ | -------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------- | ----------------------- | ------------------- |
| MCP-ARMS-001 | connected stdio final transport                          | startup completes        | one start with safe/readable or anonymous ID; probe absent                      | adapter + tracker       | focused integration |
| MCP-ARMS-002 | connected stdio instance                                 | unexpected exit          | one crash with same instance ID/code/signal/uptime                              | adapter + tracker       | focused integration |
| MCP-ARMS-003 | connected stdio instance                                 | deliberate close         | no crash                                                                        | adapter                 | unit                |
| MCP-ARMS-004 | session has stdio + HTTP + failed server                 | first snapshot           | configured/connected/process/failed counts once                                 | pool                    | unit                |
| MCP-ARMS-005 | shared stdio connection, two sessions                    | acquire/release leases   | each session process_count=1; owner count 2 -> 1                                | pool + tracker          | unit                |
| MCP-ARMS-006 | tracked process has no owners                            | sample at 60s / 60s+1ms  | false at 60s, true after 60s                                                    | tracker                 | unit                |
| MCP-ARMS-007 | valid/invalid notification and Host message              | forward                  | strict validation, local/remote only, mobile excluded                           | shared/service/Host     | unit                |
| MCP-ARMS-008 | main receives each event kind                            | report                   | exact three lifecycle ARMS names; legacy memory ignored                         | Desktop reporter        | unit                |
| MCP-ARMS-009 | Spark Official Marketplace and Personal Source Plugin each declare a stdio MCP | discover + process start | official Plugin source=builtin with readable ID; Personal Source source=plugin with anonymous ID | loader + pool + tracker | unit |

GUI/conversation product state is unchanged, and no conversation case catalog/E2E matrix combinations are added.
