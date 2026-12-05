# Product Capability Map: Office and Computer Use Incubation Capabilities

## Feature Summary

| Field            | Value                                                                                                                                                                              |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Developer intent | Add Office suite preview/edit and Computer Use to the capability map, distinguishing current foundations from future productized capabilities                                                                                                 |
| Capability       | Office Suite & Computer Use Incubation                                                                                                                                             |
| Change layer     | presentation                                                                                                                                                                       |
| Operating mode   | planning                                                                                                                                                                           |
| Primary seeds    | `packages/ui/src/PreviewPane.tsx`、`packages/ui/src/components/ui/pdf-viewer.tsx`、`apps/spark-cli/packages/document-skills-plugin`、`packages/services/src/cua-permission-broker` |
| Out of scope     | Implementing native DOCX/XLSX/PPTX editors, changing the CUA permission model, or enabling CUA by default                                                                                                                    |

## Current Fact Versus Roadmap

| Domain       | Current                                                                                                                                                                                                         | Incubating / Planned                                          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Office preview  | workspace file preview, PDF paged/zoom preview, DOCX/DOC and XLSX read-only preview                                                                                                                                                                                                                         | PPTX high-fidelity preview, thumbnails and cross-page navigation; native Office editor still planned                 |
| Office editing  | Agents can create, edit and validate workspace artifacts through the official DOCX/PDF/PPTX/XLSX Skills                                                                                                                                                                                                                | native document/spreadsheet/presentation editing, comments, revisions, incremental save and export                         |
| Computer Use | the CUA Helper enabled by default locally on macOS/Windows, permission guidance, screen reading, native input; the model calls through the `agent.computerUse` SDK of shared-host `node_repl`, with CUA runtime/Helper state staying on the shared host; the macOS PiP session coordinator is held by the producer, Spark only publishes foreground session and turn facts; Windows shows a top operation indicator during a CUA turn through the `computer-use/operation-event` runtime sideband, with a 30-second fallback cutoff | pause/takeover, step-by-step confirmation, and Linux platform capability                                   |
| multi-device/remote    | the Desktop local Host is the CUA permission principal; the workspace file service supports local/remote                                                                                                                                                                                                                   | Web/Mobile only consume projections or attach an existing Desktop Host; remote Computer Use needs its own plan |

"Planned" nodes in the capability map express maintenance boundaries and roadmap, not currently callable product interfaces. Group-level LOC only counts landed code, not pre-filled estimates for planned capabilities.

## UI Surface Matrix

| User scenario        | UI entry                                                    | Shared implementation                                                | Display/draft owner                                                    | Default/inherit source            | Validation/gating                                             | Commit action                  | Authority/persistence                      | Mode boundary                                                 | Must remain isolated from                                 |
| -------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------- | ------------------------------------------------------------- | ------------------------------ | ------------------------------------------ | ------------------------------------------------------------- | --------------------------------------------------------- |
| preview Office/PDF files | Workspace File Tree → Preview Pane                          | Preview Pane, PDF Viewer, future Office renderer                       | Renderer preview state                                                 | workspace file metadata           | MIME/extension, size, conversion capability                                | read-only open/page/zoom             | Host file/document service; workspace file | Desktop/Web/Mobile UI reusable; local/remote have different service sources         | Agent document generation and native edit commits                              |
| edit Office files     | future Office Editor                                          | future document/spreadsheet/presentation editing shell                                             | Renderer editor draft                                                  | current workspace file version           | file type, write permission, version conflicts                                    | save/export/comment/revision   | planned Host Office Document Service      | must support workspaceIdentity; path IO uses workspacePath        | direct workspace execution of CLI Document Skills                      |
| Agent creating or editing documents | Conversation + DOCX/PDF/PPTX/XLSX Skill                     | CLI Skill runtime, built-in tools and scripts                                    | Agent turn                                                             | official document-skills plugin       | Skill enabled, dependencies available, tool permissions                                | writing/modifying workspace artifacts            | Spark CLI tool execution + workspace files | local/SSH/WSL/Docker each execute in their own CLI workspace                    | native Office Editor draft state                               |
| using Computer Use    | generic `node_repl` tool results, CUA permission guidance; Windows top operation indicator | shared-host node_repl runtime, CuaControlPort, Helper, Desktop Main native projection | CLI runtime lifecycle; Host CUA turn tracker; Renderer generic node_repl projection | MCP config + explicit kill switch | macOS/Windows, local Host, trusted Helper/broker token and platform permissions | observe/click/type/open app    | Desktop-local CUA Helper + shared-host CUA runtime | macOS/Windows desktop-local; mobile goes through shared-host attachment | remote host self-building a Helper, other MCP/subprocess inheriting the broker token |
| pause or human takeover       | future Computer Use control surface                           | future step projection / takeover protocol                             | Renderer control intent                                                | active CUA operation              | operation phase, permissions, high-risk actions                                    | pause/confirm/take over/resume | not yet defined; the capability map keeps only a planned node             | the control-ownership semantics of Desktop and mobile need a separate spec                     | ordinary conversation stop/permission semantics                    |

## Shared And Divergent Behavior

| Concern              | Shared across surfaces                                  | Deliberately different                                           | Why it matters for this change                     |
| -------------------- | ------------------------------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------- |
| UI/component         | reuse the Preview Pane, Conversation Timeline and permission dialog framework | the Office editor and Computer Use control panel own independent draft/control state       | must not miswrite "being able to see a tool card" as a complete Computer Use UX |
| Option source        | file types and Skill/MCP contributions all come from existing registries    | Office format capability and CUA platform capability are judged separately                           | one capability being available does not mean the other is available                     |
| Commit effect        | both ultimately affect the user-visible workspace or desktop state                  | Office saves write files; CUA actions change external apps                          | the permission, undo and recovery models are completely different                       |
| Persistence/recovery | Conversation only projects the tool lifecycle                         | Editor draft/version and CUA live control share no session recovery semantics | recovery protocols must be defined separately before a future implementation                     |

## Feature Relationships

| Rank           | From                              | Semantic edge                    | To                                            | Condition                                                                                     | Why inspect it                                              | Evidence                                                                          |
| -------------- | --------------------------------- | -------------------------------- | --------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------- |
| must-inspect   | Office preview/editing experience              | reads/writes through             | Host Office Document Service                  | when the native Office UI lands                                                                         | Renderer does not directly hold Node/LibreOffice file IO                | `IPlatformService` / Host layering constraints                                                |
| must-inspect   | Document Skills                   | produces workspace artifacts for | Office Preview                                | current DOCX/PDF/PPTX/XLSX skill runs                                                            | Agent production and UI preview are two owners                            | `docs/document-skills-plugin.md`                                                  |
| must-inspect   | Computer Use SDK via node_repl    | executes through                 | shared-host CuaControlPort → Helper/Broker    | macOS/Windows desktop-local                                                                  | high-permission actions must go through the signed Helper and fail closed                  | `docs/cua-permission-broker/zcode-cua-permission-broker.md`                       |
| should-inspect | Computer Use lifecycle projection | renders in                       | Conversation Timeline + Windows top indicator | Conversation uses the generic tool lifecycle; the Windows top indicator independently consumes `computer-use/operation-event` | the top indicator only expresses that the Agent is operating, not a live view or a takeover workbench | `packages/ui/src/v4`, `packages/desktop/src/main/windowsCuaOperationIndicator.ts` |
| invariant-only | Remote/Mobile Host                | must not create                  | Desktop CUA Helper                            | SSH/WSL/Docker/mobile remote                                                                  | the CUA authorization principal is the local desktop Helper                               | CUA broker fact spec                                                              |
| invariant-only | CUA broker credential             | must remain isolated from        | other MCP/hooks/Bash                          | all CUA runs                                                                                 | prevent confused-deputy                                        | CUA broker fact spec                                                              |

## State Owners And Commit Sinks

| State/fact                      | Draft/display owner            | Authoritative owner                                     | Commit command/service                                           | Persistence/cache                     | Evidence                          |
| ------------------------------- | ------------------------------ | ------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------- | --------------------------------- |
| Preview page/zoom               | Renderer                       | Renderer preview component                              | read-only UI action                                              | ephemeral                             | PDF Viewer                        |
| Office file bytes/version       | Renderer draft (planned)         | Host workspace document service (planned)                 | save/export                                                      | workspace file                        | layering constraints                          |
| Agent document edit             | Conversation projection        | CLI Tool/Skill runtime                                  | Read/Write/Edit/Bash/Skill                                       | workspace file + session event        | document-skills plugin            |
| CUA permission subject          | Permission dialog              | signed Computer Use Helper                                       | request_access / system settings                                 | macOS TCC                             | CUA broker docs                   |
| CUA observation/action          | Generic node_repl projection   | CuaControlPort + Helper broker                          | `agent.computerUse.<tool>` via `mcp__node_repl__js`              | tool result/session event             | CUA broker implementation         |
| Windows CUA operation indicator | Desktop Main native projection | CLI runtime lifecycle + desktop-local Host turn tracker | `computer-use/operation-event` → Host→Main `cua-operation-state` | ephemeral; does not enter snapshot/replayable | `windowsCuaOperationIndicator.ts` |
| macOS CUA PiP session surface | `@spark/cua` native presentation | Desktop Main focus router + Host turn fact publisher | typed `pip-session` presentation client | Helper process-local; does not enter snapshot/replayable | producer `PipSessionCoordinator` |
| Human takeover                  | future dedicated UI                    | undefined                                                  | undefined                                                           | undefined                                | roadmap only                      |

## State And Delivery Boundary

```text
Office
Renderer Office Preview / Editor
          |
          | read / convert / save (Editor backend planned)
          v
Host File Service + Office Document Service
          |
          v
workspacePath files
          ^
          | DOCX/PDF Skill + CLI tools (current)
Spark CLI Document Skills

Computer Use (current macOS/Windows desktop-local beta)
Renderer Conversation / Permission UI
          ^
          | ProductProjection / tool lifecycle
Spark CLI MCP Runtime -- node_repl js / CUA SDK call -->
          |
          | shared-host bridge token + request context
          v
Local Host CUA Broker --> signed Spark Computer Use.app --> AX / Screen / Input

CLI runtime lifecycle
        -> computer-use/operation-event sideband
        -> desktop-local Host turn tracker
        -> strict Host→Main cua-operation-state
        -> capture-excluded Windows BrowserWindow

sideband is sent before legacy delivery filtering; it is not `session/event`, does not require
`deliveryKind`/subscription projection, and does not enter snapshot, replayable recovery, relay or
Renderer state.

Mobile/Web -- shared-host attachment --> existing Local Host
Remote Host --------------------------X--> create/launch local Computer Use Helper
```

## Must-Preserve Invariants

| Invariant                              | Surfaces/modes                    | Proof needed                                                       | Evidence                       |
| -------------------------------------- | --------------------------------- | ------------------------------------------------------------------ | ------------------------------ |
| planned nodes do not masquerade as delivered features               | capability map                            | node scope clearly marks "current/planned", group LOC only counts current code                  | map data + detail panel        |
| Renderer does not directly own Office platform IO     | Desktop/Web/Mobile                | future parse/convert/save goes through injectable Host services                          | architecture spec              |
| Document Skills and native Editor drafts are isolated | Agent + UI                        | Skills work independently; cancelling the Editor does not undo Agent-committed files               | document skill boundary        |
| CUA enabled by default and fail closed             | macOS/Windows Desktop             | `zcode-cua` does not run bare when explicitly disabled or when the broker/trusted runtime fails               | CUA broker spec/tests          |
| Remote/Mobile do not start their own CUA Helper        | remote/mobile                     | only shared-host attachment reuse of the local Host is allowed                        | web remote + CUA spec          |
| Windows indicator does not enter screenshots or replayable    | Windows Desktop/Mobile attachment | `setContentProtection(true)`; state only travels the Host→Main ephemeral message | operation indicator spec/tests |

## Codegraph Evidence

The current capability-map worktree has no codegraph index, so this pass used precise `rg`/file-list checks against the current implementation, claiming no complete call graph for unindexed code.

| Seed                            | Query               | Direct callers / key path                                                                                        | Depth | Interpretation                                                   |
| ------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------- | ----- | ---------------------------------------------------------------- |
| `PdfViewer` / Office Preview    | file/symbol scan    | Preview Pane → lazy PDF/Office content → file service                                                            | 2     | current: PDF, DOCX/DOC, XLSX read-only preview; PPTX/native editor still planned |
| `document-skills-plugin`        | package/assets scan | official plugin seed → Skill discovery → scripts/references                                                      | 2     | current DOCX/PDF/PPTX/XLSX Agent production capability, not a native editor       |
| `createDefaultCuaProductHelper` | focused call scan   | local services → shared-host CUA control port → Helper Host → broker                                             | 2     | CUA enabled by default but still limited to desktop-local, and disabled by an explicit kill switch      |
| `WindowsCuaOperationIndicator`  | focused call scan   | CLI runtime lifecycle → `computer-use/operation-event` → desktop-local Host tracker → Host→Main → native overlay | 4     | Windows shows a read-only operation indicator triggered by the Computer Use cell, with a 30-second fallback cutoff; live view and takeover are still unimplemented         |

## Graph Drift Candidates

| Candidate               | Live-code evidence                      | Missing/stale graph relation           | Proposed follow-up                                    |
| ----------------------- | --------------------------------------- | -------------------------------------- | ----------------------------------------------------- |
| Document production     | the official DOCX/PDF plugin is enabled by default         | Extension Runtime has only a generic Skills node | add a dedicated Document Skills node                         |
| Computer Use foundation | CUA broker/Helper/AX/Input already have substantial implementation | the existing single "CUA permission assistant" node over-compresses     | split into Helper lifecycle, trusted broker, observation and input-execution nodes |
| Native Office UX        | currently only PDF preview                       | the map has no roadmap boundary                     | add an incubation group, and explicitly mark DOCX/XLSX/PPTX native UX as planned    |

## Graph Delta

| Status    | Node/edge                                   | Semantic reason                                | Evidence      | Action   |
| --------- | ------------------------------------------- | ---------------------------------------------- | ------------- | -------- |
| confirmed | `capability.office-computer-use-incubation` | the user asked to add Office and Computer Use future capabilities   | user decision | update the map |
| confirmed | Office preview/edit roadmap nodes           | current PDF/Skills and future native Office UX must be separate | code + user   | update the map |
| confirmed | Computer Use Host/CLI support nodes         | the current CUA implementation spans the Host broker and CLI MCP         | code/docs     | update the map |
| confirmed | remote/mobile isolation edges               | the current Helper is desktop-local only                   | CUA fact spec | update the map |

## Unresolved Questions

| Question                             | Candidate answers                      | Scope difference                        | Owner                     |
| ------------------------------------ | -------------------------------------- | --------------------------------------- | ------------------------- |
| Office native editor's parse/render kernel | Web/WASM; Host conversion; hybrid        | affects Web offline capability, remote latency and file consistency | Future Office owner       |
| Computer Use human-takeover protocol            | single-owner lease; step-by-step confirmation; take over only after pause | affects multi-device control ownership, recovery and audit              | Future Computer Use owner |
| Linux Computer Use                   | per-platform native backend; not supported for now           | affects the permission model, packaging and the E2E matrix           | Platform owner            |

## Boundary Decisions

| Boundary  | Decision                                                                                 | Includes                                                                      | Excludes / prunes                                           | Source                                   |
| --------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------- |
| map placement  | Renderer adds a new incubation-experience group, Host/CLI add support nodes in existing groups                                     | product entries, platform base, Agent runtime                                             | build a fourth product runtime layer                                        | user + architecture                      |
| current/future | scope clearly marked, LOC counts current only                                                             | PDF, DOCX/DOC/XLSX Preview, DOCX/PDF/PPTX/XLSX Skills, macOS/Windows CUA beta | writing PPTX preview or the Office native editor as done          | user + code                              |
| CUA platform  | the local macOS/Windows Helper is the current product permission principal; the model calls through the shared-host `node_repl` SDK; Windows Main additionally projects a top indicator triggered by the Computer Use cell with a 30-second fallback cutoff | shared-host attachment                                                        | remote Host self-building a Helper, writing indicator state into replayable/snapshot | CUA fact spec + operation indicator spec |
| Office IO | future service boundaries first belong to Host Workbench Services                                                 | local/remote files, conversion, saving                                                 | Renderer direct Node/LibreOffice IO                           | architecture                             |

## Accepted Cases

| Case ID        | Setup                     | Action       | Assertions                                                          | Evidence layers | E2E status |
| -------------- | ------------------------- | ------------ | ------------------------------------------------------------------- | --------------- | ---------- |
| DOC-CUA-MAP-01 | load the capability map                | search Office  | finds the standalone incubation group and the document/spreadsheet/presentation/edit nodes                             | data + DOM      | automated  |
| DOC-CUA-MAP-02 | select an Office node          | view first-order relations | can trace to the Host document service and CLI Document Skills               | data + DOM      | automated  |
| DOC-CUA-MAP-03 | search Computer Use         | select a node     | can trace Renderer UX, Host CUA and CLI MCP, scope shows current/planned | data + DOM      | automated  |
| DOC-CUA-MAP-04 | Desktop/Mobile, light/dark themes | adapt the global view | the new group does not occlude, no horizontal page overflow                                          | screenshot      | manual     |

## Planning Handoff

| Item             | Destination                                | Status   |
| ---------------- | ------------------------------------------ | -------- |
| Spec update      | `docs/product-capability-map.md`           | complete |
| Case catalog     | Accepted Cases in this doc                        | complete |
| Coverage matrix  | Accepted Cases in this doc                        | complete |
| Decision backlog | Unresolved Questions in this doc                  | complete |
| E2E handoff      | dev-docs data/layout tests + browser smoke | ready    |
