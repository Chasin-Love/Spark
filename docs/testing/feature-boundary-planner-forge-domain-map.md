# Feature Boundary Planner Spark Domain Map

## Background

After `feature-boundary-planner` generalized from a conversation-specific skill into Spark's universal feature-boundary clarification entry, the main flow kept
formal-proof, the case catalog, and the user-pruning method, but the core is to ask the feature boundary first. When the user later raises questions like "switch model",
"phone mode", "queue feature", "rendering performance", "persisted data updates", "monitoring instrumentation", or "data tracking", the skill must first list the potentially crossing
product states, then guide the user to prune step by step, instead of only applying conversation's default dimensions.

## Goals

- Add a Spark capability-domain and cross-axis reference inside the skill, helping users locate related docs, code, and state owners from natural-language requirements.
- Make the matrix enumeration cover real product crossing points: desktop, Web, phone remote control, remote workspace, model/provider, queue, persistence, telemetry,
  rendering performance, permission/tool/MCP, theme/locale.
- Keep `SKILL.md` lean; put the detailed domain map into `references/` for on-demand loading.
- Keep the user-pruning mechanism: the skill may only propose candidate semantics and impact surface, never silently decide product behavior for the user.

## Main fact sources

| Capability domain              | Representative docs                                                                                                                                   | Representative code entry                                                                                                                                                                   |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Architecture and message flow  | `docs/architecture/forge-code-architecture-overview.md`, `docs/architecture/message-flow.md`                                                          | `packages/shared`, `packages/services`, `packages/desktop`, `packages/ui`, `apps/spark-cli`                                                                                    |
| Conversation state space       | `docs/forge-protocol.md`, `docs/conversation-product-state-space.md`, `docs/testing/conversation-session-*.md`                                        | `packages/formal-proof`, `packages/ui/src/v4/conversationProjectionStore.ts`, `apps/spark-cli/packages/bootstrap/src/forge-protocol-v4/`                                       |
| Models and Providers           | `docs/working-memory/provider-refactor/design/`                                                                                                       | `packages/provider`, `packages/provider-node`, `packages/services/src/provider-runtime`, `packages/ui/src/settings`                                                            |
| Phone remote and replayable    | `docs/web-remote-control/*.md`, `docs/forge-protocol.md`                                                                                              | `packages/shared/src/forge-protocol-v4/`, `packages/ui/src/v4/agentConversationTransport.ts`, `packages/desktop/src/main/webRemoteControlManager.ts`                           |
| Queue / command                | `docs/ui/chat-message-queue.md`, `docs/forge-protocol.md`                                                                                             | `packages/shared/src/forge-protocol-v4/command.ts`, `packages/ui/src/v4/SessionPane.tsx`, `apps/spark-cli/packages/bootstrap/src/forge-protocol-v4/commands/handlers/queue.ts` |
| Persistence / identity         | `docs/task/task-sqlite-index.md`, `docs/task/task-snapshot-on-demand.md`, `docs/remote-workspace-session-unified-settings.md`                         | `packages/services/src/session/taskIndexRepo.ts`, `packages/ui/src/store/tabWorkspaceIdentity.ts`, `packages/shared/src/workspaceSessionRestore.ts`                            |
| Rendering performance          | `docs/chat/message-render-performance.md`, `docs/performance/streaming-tool-input-backpressure.md`, `docs/performance/renderer-production-logging.md` | `packages/ui/src/v4/ConversationTimeline.tsx`, `packages/ui/src/v4/ConversationRowView.tsx`, `packages/ui/src/v4/conversationProjectionStore.ts`                               |
| Monitoring / telemetry / usage | `docs/monitoring/performance-telemetry-catalog.md`, `docs/monitoring/business-monitoring.md`, `docs/usage-stats-app-coding-plan-split.md`             | `packages/ui/src/lib/appTelemetry.ts`, `packages/ui/src/lib/uiPerfArmsTelemetry.ts`, `packages/services/src/telemetry`, `packages/services/src/usage-stats`                    |
| Permission / tool / MCP        | `docs/permission-project-approval.md`, `docs/mcp-platform-boundary.md`, `docs/agent-tool-call-renderer.md`                                            | `packages/shared/src/forge-protocol-v4/`, `packages/shared/src/mcp.ts`, `packages/ui/src/v4/V4InteractionDialogs.tsx`, `packages/ui/src/ToolCallBlocks*`                       |
| Theme / locale / mobile shell  | `docs/ui/zai-themes.md`, `docs/ui/default-theme.md`, `docs/web-remote-control/mobile-theme-control.md`                                                | `packages/ui/src/i18n`, `packages/ui/src/useTheme.ts`, `packages/ui/src/WebRemoteControlMobileShell.tsx`, `packages/shared/src/protocol.ts`                                    |

## Skill behavior requirements

1. When the user gives a Spark feature or bug-prone interaction, first map the requirement to 1-4 capability domains, read the corresponding source docs, then look at code.
2. Record the state owner for each capability domain: UI local state, Zustand store, host service, desktop main, relay, agent runtime, SQLite /
   session file, remote host, or backend API.
3. Dimension extraction must include endpoint type and delivery semantics: desktop `desktop-continuous` and phone `web-remote-replayable` cannot substitute for each other.
4. For workspace-level state, distinguish `workspaceIdentity`, `workspacePath`, and `workspaceKey = workspaceIdentity?.trim() || workspacePath`.
5. Enumerate candidate crossing combinations first, then prune with guards, invariants, equivalence classes, and representative cases; every pruned combination must name its invariant.
6. `undefined` cases must become small-batch questions for the user, with candidate answers and impact surface.
7. An accepted case must state setup, action, assertion, and evidence layers, including at least one non-UI evidence layer.

## High-risk crossing axes

| Crossing axis                                                           | Why it must be considered explicitly                                                                                                               |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Model switch x task switch / new / send / fork / edit / queue            | The model fact source spans toolbar, workspace default, task config, task meta, draft session, provider registry, and runtime `defaultModelRef`. |
| Model/provider x remote workspace                                       | The local app-global provider registry differs from the remote runtime's execution fact source; reconnect and runtime restart expose stale state. |
| Phone remote x queue / permission / elicitation / stop                   | The phone end depends on replayable mirror, snapshot watermark, owner command, and host command queue; it cannot be inferred from the desktop local queue. |
| Replayable snapshot x persisted data                                    | `ForgeTaskSnapshot.runtime` is a response-state runtime supplement, never written back to session JSON; the task index only owns list metadata. |
| queue x stop / compact / goal / edit / fork                             | The queue is future user intent and must not be implicitly rewritten by compact, edit, or fork; post-stop autoDrain semantics need to be explicit. |
| rendering performance x streaming tool input / background task / replay | Large tool input, Markdown, Mermaid, background tasks, and replayable gaps amplify store writes, parsing, and React render cost. |
| telemetry x message stream / tool step / privacy / volume               | High-frequency step/chunk-level events amplify ARMS or log volume; user content, credentials, hashes, and raw payloads must not enter channels they should not. |
| theme / locale x desktop / mobile / persisted settings                  | Desktop and phone-remote theme preferences are decoupled; locale can affect commands, menus, toasts, screenshot assertions, and test copy. |
| workspace identity x cache / task list / skill/plugin/MCP load          | A remote workspace cannot be isolated by path alone; cache, queue, config, task list, and remote history all use the identity fallback rule. |
| tool/MCP/permission x mobile remote                                     | MCP platform capability goes through `IPlatformService` and shared-host attachment; permission options must pass through the agent response, never guessed by the UI. |

## Acceptance

- `feature-boundary-planner`'s `SKILL.md` points to the new domain map reference and requires clarifying the feature boundary before capability-domain mapping in its flow.
- The reference file covers the capability domains, fact sources, state owners, and high-risk crossing axes above.
- The case planning template accommodates domain scope, state owners, high-risk crossings, and evidence layers.
- Run skill validation, `pnpm typecheck`, and `pnpm lint`.
