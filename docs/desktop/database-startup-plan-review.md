# Todo 145 kickoff review and impact surface

For later implementation and verification see [Implementation re-review](./database-startup-implementation-review.md); this document keeps the kickoff-time review trail, and the "to be implemented" below is a historical state.

Date: 2026-09-14. Conclusion: the product goal, exclusion scope and acceptance dimensions are sufficient to enter implementation phase A; this is not implementation complete or release passed.
Execution entry: [Todo 145](../working-memory/provider-refactor/steps/todo-145-global-database-startup-loading.md). This round only reviews and organizes docs; no product code changes, no continued performance testing.

## Feature Summary

| Field | Content |
| --- | --- |
| Developer intent / Capability | uniformly prepare the local database before the main UI, accurate failure hints, low-overhead disk observation and ARMS diagnostics |
| Change layer / Operating mode | presentation、validation、commit-effect、persistence、recovery；planning |
| Primary seeds | renderer main/Root、Host InitLocal、createLocalServices、TaskIndexRepo、Agent storage bootstrap/runner、ARMS reporter |
| Out of scope | SQL/ledger/checksum changes, batching, full-DB backup, full remote pre-connection, generic telemetry platform, 20 GB performance commitment |

## UI Surface Matrix

| Scenario/entry | Shared implementation | Display state/default source | Validation and action | Authority and target | Mode isolation |
| --- | --- | --- | --- | --- | --- |
| Desktop renderer cold start | standalone startup shell to be implemented, base loading reusable | Host snapshot; theme/language along existing local sources | mount Root only when required DBs + required services ready; failure retry | Host attempt; SQLite transactions/ledger | works without a workspace; no account network dependency |
| Workspace/chat Root | old hook integration to be removed | tabs restore normally after startup completes | keep server-side admission, no global-prepare restart on tab switch | original workspace/Agent owner | identity/path not mixed; active-first restore rule kept |
| Remote workspace | existing connection shell and remote startup capability | the service source of the corresponding remoteSessionId | read migration state only after connection ready; reconnect still possible on failure | the corresponding remote DB | does not wait for other historical SSH/WSL/Docker; old Agents compatible per capability |
| Phone /remote | startup-state projection of shared-host attachment | same Host snapshot, not an independent runtime | observe, reconnect; startup-failure recovery follows the desktop owner | same backend ledger | replayable does not spread to desktop continuous; Main/relay only forward |
| Web server/standalone CLI | inject reporter and original storage entries | their own config and actual DBs | keep their startup admission; no Electron SDK dependency | their own runtime environments | the desktop shell is not a precondition of backend data safety |

## Shared And Divergent Behavior

| Concern | Shared | Differences and reasons |
| --- | --- | --- |
| UI/component | base loading/i18n reusable | global startup page rewritten; remote connection errors must not be mapped as local migration errors |
| Option source / Default | database path resolved along actual config | no Provider/model candidates or default-value changes introduced; different DBs prepared independently |
| Validation / Commit effect | prepare first, business after; unified safe errors | desktop owns retry; phone observes; SQL locks decided by SQLite |
| Persistence/recovery | freeze the original SQL, ledger, single-DB transactions | no cross-DB rollback between the two DBs; telemetry terminal-state back-reporting does not become the migration state source |

## Feature Relationships

| Rank | From → semantic edge → To | Reason and source basis |
| --- | --- | --- |
| must-inspect | renderer ServicePort → mount Root → hooks | `renderer/src/main.tsx` currently mounts Root on receiving business ports; the startup page must exist earlier and independently |
| must-inspect | Host InitLocal → createLocalServices → background sync | `host/index.ts`, `services/src/node.ts` have background startup during assembly; cannot only move the UI |
| must-inspect | TaskIndex/Automation/OffPeak Repo → ensureReady → same tasks-index | all three Repos open SQLite; TaskIndex has post-migration repair; a complete ledger does not equal initialization finished |
| must-inspect | Agent bootstrap → original SQL runner → COMMIT/error | `app/session-store.ts`, `migration-runner.ts`; the original cause is kept but classification is coarse; finally must not override the original error |
| must-inspect | original error → schema → UI/ARMS | `errors.ts`, shared `forgeStorageStartupStateSchema`, `DatabaseStartupLoading` need synchronized classification |
| must-inspect | Main telemetry → SDK reporter → HTTP receipt | the installed SDK sendCustom returns void, request does not check HTTP status at that layer; a send call is not proof of ingestion |
| should-inspect | environment warmup/update exit → Host lifecycle | the 4.5-second environment budget of `desktopWindowLifecycle.ts` must not be misapplied to long migrations; exit/install keeps releasing resources |
| conditional | remote connection / mobile attachment → corresponding runtime | an unconnected agent must not trigger DB failure; no extra Host/Agent may be created |
| invariant-only | CommandInbox / owner lease / replay profile | the startup change does not change accepted-input, stream and snapshot-restore semantics |
| evidence-only | old lock/crash/original SQL regressions and pending E2E | reusable test basis, but the old loading-passed conclusion cannot be reused |

## State Owners And Commit Sinks

| State | Display/mirror | Authoritative owner | Commit and persistence |
| --- | --- | --- | --- |
| migrated items | Host/UI progress | SQLite ledger | original transaction COMMIT |
| this preparation | UI snapshot, Main telemetry mirror | Host coordinator | in-memory attempt; must not resume migration from telemetry files |
| error and recovery state | UI/ARMS same-source classification | the failing-stage executor and Host | original cause for local diagnosis; safe codes cross-process |
| disk observation | Host aggregates, Main small summary | OS statfs return values | only peak/min/coverage summaries; not physical exclusive cost |
| telemetry pending terminal states | Main reporter | send confirmation/receiver | bounded memory with at most 64 KiB / 7-day back-reporting; must not affect app ready |

## Must-Preserve Invariants

Original SQL/checksum/ledger unchanged; the prepared DB path equals the business DB path; single-DB atomic commit; ready only after Host required repairs complete;
new users without a workspace are not bypassed; failure creates no empty DB; unknown errors are not disguised as FULL/OOM; telemetry does not block preparation;
multi-window/standalone CLI use SQLite mutual exclusion; remote identity, shared-host, continuous/replayable unchanged.
The proof entries are Todo 145 GLOBALDB-01~26, all pending new-implementation verification.

## Codegraph Evidence

There is no codegraph among the currently callable tools, **no codegraph automatic impact-surface scan was executed**. This round substitutes semantic-graph declarations and precise source reading, and does not claim completed depth-2/3 static call-graph proof.

| Seed | Checked direct chain | Depth/explanation |
| --- | --- | --- |
| createWindow / spawnHostProcess | dom-ready, environment budget, ServicePort, existing Host remount | manual local chain; not a full-index result |
| renderer Root / useStorageStartup | mount after business ports, prepare triggered only with a workspace | old integration conflicts with the new product goal |
| Repo ensureReady / runTasksDatabaseMigrations | mkdir → DatabaseSync → WAL/migration → post-repair | multiple entries to the same DB must be unified |
| openStartupSessionStore | getSessionDbPath → openStartup → migration progress | the real config path must run through the new entry |
| ARMS custom/reporter | final payload capture → void sendCustom → fetch | the original send capture cannot prove network delivery |

## Graph Drift Candidates / Graph Delta

Confirmed product semantics: global database preparation precedes business Root/workspace restore, Host initialization is in this round's scope; the graph still mainly describes active-workspace startup.
This round supplements the existing startup capability with aliases, current TODO/review docs and existing Host/renderer/Repo/error/telemetry code seeds, keeping node IDs, and does not write the not-yet-implemented coordinator as current code.
Other unrelated graph drift is not fixed; the full graph and seed check results are noted in this round's verification record; old dangling edges do not count as new.

## Unresolved Questions / technical pre-implementation items

There are no product-scope questions needing user re-confirmation. The following are design tasks that phase A must complete within the authorized scope; UI must not be changed by skipping them:

| Task | Choice boundary | Completion evidence |
| --- | --- | --- |
| Host SQLite execution and post-repair | prefer the Host-owned Worker; migration results reused, Repo reopen does not repeat heavy initialization | concrete lifecycle/dependency graph and idempotency test entries |
| workspace-less session DB preparation | Agent original storage entry; actual config consistent with the later runtime, no fake workspace constructed | config precedence, command/protocol, connection-close contract |
| startup channel and retry | observable before business services publish; snapshot + subscription, old attempts invalidated | protocol/schema and timing test design |
| telemetry receipt confirmation and back-reporting | minimal SDK fix or a supported exit, no temporary bypass | packaged version/patch audit, HTTP receipt contract, failure tests |
| required physical DB list | tasks-index and session confirmed; check other required stores | each item's path/consumers/readiness condition/exclusion reason |

If the source audit proves these product boundaries must change, communicate with concrete reasons; do not repeatedly request authorization for routine technical choices.

## Clarification Log / Boundary Decisions

| User decision | Fixed boundary |
| --- | --- |
| no migration-script changes | no optimization/batch/checksum branches |
| loading before the main UI, including Host | redo startup orchestration, old workspace UI removed |
| low burden, only meaningful peaks | one 2-second in-flight statfs, only aggregating the largest observed space drop; cannot claim zero IO |
| diagnosable on failure, disk-shortage reminder | clear FULL/ENOSPC/EDQUOT mapping; safe hints and ARMS same-source; bounded reliable back-reporting |

## Domain Scope / Dimensions / High-Risk Cross-Products

4 main domains: startup process boundary, persistence migration, cross-end display/recovery, telemetry. The formal enumerator currently focuses on conversation turns and is not applicable to directly proving this startup flow; this round uses table-driven scenarios and does not run formal proof tools.
Dimensions: new/old/partial/migrated DB × checking/waiting/migrating/committing/post-init/service-ready × local/remote/phone × failure category × whether the cause is confirmable × same/different physical DB × sampling/network availability.
High-risk combinations: Host committed + session failed; COMMIT failed + cleanup failed again; FULL + sampling still shows remaining space; Worker/Host crash + old snapshot; multi-window + same DB; APFS multi-volume + double counting; offline + disk full + back-report failed.

## Candidate Combinations / Pruning Decisions

| Decision | Status | Reason/coverage |
| --- | --- | --- |
| Todo GLOBALDB-01~26 | accepted | the user has fixed the goal and boundaries; detailed setup/action/assertion in the TODO scenarios |
| old workspace triggering global loading, generic IOERR hinting disk full | bug-candidate | disallowed by the new startup and error contract; 02/03/24 |
| entering normal business with migration unfinished, auto-skip on timeout, deleting the ledger to retry | pruned | atomicity and admission invariants |
| preparing all historical remotes together, phone starting another Agent | pruned | remote connection and shared-host boundaries; 15/16 |
| full permutation of all OS × all errors × all themes | pruned | error unit tests + representative UI/platform cases, avoiding duplicate combinations |
| 20 GB performance, precise instantaneous disk peaks, guaranteed permanent offline delivery | ignored/explicitly excluded | no measurement authorization or impossible to guarantee; no faked passes |

## Accepted Cases / Planning Handoff / Matrix Backfill

| Deliverable | Location | Status |
| --- | --- | --- |
| current product requirements, error mapping, 26 scenarios | Todo 145 | doc complete, tests not executed |
| implementation spec | database-migration-startup-gate-plan.md | phase-A rewrite; old version kept for historical reference only |
| case catalog / coverage matrix | conversation-session-case-catalog.md / testing/conversation-session-e2e-coverage-matrix.md | this round adds GLOBALDB planned entries; old DBSTART kept as history |
| decisions and impact surface | this document | manual source review complete, codegraph unavailable |
| E2E handoff | e2e-case-lifecycle | planned; spec first, then tests first, then code |

E2E uses isolated HOME/data directories, frozen old DBs, stage latch/lock owner/COMMIT barriers; no timing guesses by sleep.
Space shortage is verified against real SQLite capacity limits and error injection for classification, without filling the user's disk; no model requests, necessary business verification along case-local replay.
A runnable desktop environment needs backfilling (Electron previously crashed before the cases), Windows/macOS packaged Worker/subprocess, phone and remote verification. They are release gates and do not block phase-A design and unit-test implementation first.

## This round's doc verification

`pnpm typecheck`, `pnpm lint`, `git diff --check` pass. The graph YAML parses, node IDs are unique, and the doc/file/symbol text seed validation of the startup capability passes; the existing 4 dangling edges did not increase. Symbol text existing does not equal codegraph indexing or complete call analysis; there is no automatic codegraph tool, so the manual-review limitation stays.
This round has no product code changes and did not run migration, disk performance or UI E2E; the 26 planned scenarios were not marked as test-passed.
