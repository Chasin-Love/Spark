import { requestVerificationReasons } from "../request-security-edition/verification-policy.js";
import { forgeProtocolTraceSchema } from "./trace.js";
export * from "../app-control/contract.js";
import { appControlProtocol, appControlCancelMethod } from "../app-control/contract.js";
// The Bot reverse-reply name resolution / pending clarification result uses the same strict schema as the App and CLI.
export { channelReplyRequestSchema, channelReplyResultSchema } from "../channel-mention.js";
export { forgeProtocolTraceSchema, type ForgeProtocolTrace } from "./trace.js";
// Read-only plugin queries for extension process P2 (plugins/readUserOptions, plugins/mentionItems).
export * from "./plugin-host-queries/contract.js";
import {
  databaseMigrationFactsSchema,
  databaseStartupErrorCodeSchema,
  databaseStartupErrorDetailsSchema,
} from "../database-startup.js";
import {
  MCP_APPS_APP_TOOLS_MAX_PER_INSTANCE,
  MCP_APPS_APP_TOOL_CALL_ID_MAX_CHARS,
  MCP_APPS_APP_TOOL_ERROR_MESSAGE_MAX_CHARS,
  mcpAppsAppToolCallResultSchema,
  mcpAppsAppToolDescriptorSchema,
} from "../mcp-apps/appTools.js";
import { mcpAppsSamplingParamsSchema, mcpAppsSamplingResultSchema } from "../mcp-apps/sampling.js";
import { mcpAppInstanceSchema } from "../mcp-apps/instance.js";
export { conversationQuoteSchema, conversationQuotesSchema } from "../conversationSelection.js";
/* oxlint-disable eslint(max-lines) -- the Spark Protocol schema needs a single-file export, so the app and agent share the same protocol contract. */
// -- Legacy protocol deletion boundary --
// About 257 exports remain: legacy Spark Protocol method contracts, request/response/event schemas,
// session/workspace state snapshot projections, etc. (load-bearing types have moved to forge-protocol-legacy-types.ts).
// Dead words deleted at the root (vocabulary + schema + both implementations): session/steer, session/rewind,
// session/rewindCascade、session/previewFileRewind、session/applyFileRewind、
// the whole prompt/enhance cluster (including the promptEnhanceResult notification), plugins/marketplace/list;
// the session/fork client chain is deleted (op + schema kept = consumed by the v4 forkSessionAtMessage hook).
// Consumers: the services legacy stack (forgeProtocolClient/sparkAgent/sparkAgentService/sparkSession*),
// the CLI bootstrap legacy protocol server (forge-protocol/server-operations, plugins, session-mapper, etc.),
// the UI legacy projection (read paths such as sparkSessionProjection).
// When the above legacy protocol client/server groups are deleted, this whole file is deleted.
// Note: schemas with zero external consumers are mostly internal dependencies of surviving schema unions, and are handled together with the host file, not deleted alone.
import { z } from "zod";
import { accountProviderUnavailableReasonSchema } from "../account-provider-state.js";
import { bashOutputDisplaySchema } from "../bash-output-display.js";
import { sparkAutomationBotDeliveryTargetSchema } from "../bots.js";
import { executionOutputPreviewSchema } from "../execution-output-preview.js";
import { completeModelPropertiesDataSchema } from "../model-config.js";
import { modelExecutionSchema } from "../model-execution.js";
export type { ModelExecutionSelectionFallback } from "../model-execution.js";
export * from "../off-peak-execution.js";
import { modelSelectionSchema } from "../model-selection.js";
import { APP_USAGE_RANGES, appUsageSnapshotSchema } from "../usage-stats.js";
import { DYNAMIC_WORKFLOW_MODES } from "../dynamic-workflow-feature.js";
import { errorAttributionSchema } from "../forge-protocol-v4/snapshot.js";
import { workflowLaunchMetaSchema } from "../forge-protocol-v4/workflow-row-meta.js";
// Background details share a slimmed read-only response schema, carrying no command or timing metadata.
export * from "../background-bash-output.js";
export * from "../process-diagnostic.js";
export { attachmentSourceKindSchema, type AttachmentSourceKind } from "../attachment-source.js";
import { PROTOCOL_V4_LIMITS } from "../forge-protocol-v4/core.js";

export const sparkTopicResourceReadParamsSchema = z
  .object({
    requestId: z.string().min(1).max(256),
    taskId: z.string().min(1).max(256),
    inputId: z.string().min(1).max(256),
    authorizationId: z.string().min(1).max(256),
    messageId: z.string().min(1).max(256),
    resourceIndex: z.number().int().nonnegative(),
  })
  .strict();
export const sparkTopicResourceReadResultSchema = z
  .object({
    ref: z.string().min(1),
    fileName: z.string().min(1).max(1024),
    mime: z.string().min(1).max(256),
    bytes: z.number().int().min(0).max(PROTOCOL_V4_LIMITS.attachmentMaxBytes),
  })
  .strict();
export const sparkTopicResourceCancelParamsSchema = z
  .object({ requestId: z.string().min(1).max(256), taskId: z.string().min(1).max(256) })
  .strict();
export const sparkTopicResourceCancelResultSchema = z.object({ cancelled: z.boolean() }).strict();
export type SparkTopicResourceReadParams = z.infer<typeof sparkTopicResourceReadParamsSchema>;
export type SparkTopicResourceReadResult = z.infer<typeof sparkTopicResourceReadResultSchema>;
export { activeWorkSummarySchema, type ActiveWorkSummary } from "../forge-protocol-v4/snapshot.js";
// The single source of the browser-use command/result contract: agent construction, protocol validation and the main executor share the same schema.
import {
  browserBackendListResultSchema,
  browserSessionContextKindSchema,
} from "../browser-use/backend.js";
import { browserClientModeSchema, browserCommandSchema } from "../browser-use/commands.js";
import { browserCommandResultSchema } from "../browser-use/result.js";
import { appToolSearchModeSchema } from "../app-runtime-preferences.js";
import {
  integratedTerminalShellSelectionSchema,
  replyLanguageSchema,
} from "../validationAppSettings.js";
import { sparkTaskModeSchema } from "../forge-task-mode-schema.js";
import {
  OFFICIAL_AUTH_CONSUMER_KINDS,
  OFFICIAL_MCP_AUTH_PORT_FAILURE_REASONS,
} from "../official-mcp-auth.js";
import {
  sparkSyntheticUserMessageSourceSchema as legacyZcodeSyntheticUserMessageSourceSchema,
  sparkDeliveryKindSchema,
  sparkInteractionRequestOriginSchema,
  sparkMessagePartSchema,
  sparkMessageVisibilitySchema,
  forgeMessageWithPartsSchema,
  sparkPermissionDecisionSchema,
  sparkPermissionResponseSchema,
  sparkPermissionUpdateSchema,
  sparkSessionApiRetryStatusSchema,
  sparkSessionContextUsageSchema,
  sparkSessionGoalSchema,
  sparkSessionGoalVerificationSchema,
  sparkSessionGoalVerificationTimelineSchema,
  sparkSessionInfoSchema,
  sparkSessionKindSchema,
  sparkSessionModeSchema,
  sparkSessionRuntimeStateSchema,
  sparkSessionStatusSchema,
  sparkToolStateSchema,
  forgeWorkspaceRefSchema,
} from "../forge-protocol-legacy-types.js";

export * from "../local-ttft/contract.js";
export {
  hookExecutionProjectionSchema,
  hookInvocationRowSchema,
  type HookExecutionProjection,
  type HookInvocationRow,
} from "../forge-protocol-v4/rows.js";

export {
  sessionsIndexReconcileParamsSchema,
  sessionsIndexReconcileResultSchema,
  type SessionsIndexReconcileParams,
  type SessionsIndexReconcileResult,
} from "../forge-protocol-v4/sessions-index.js";

export const SPARK_PROTOCOL_NAME = "Forge Protocol" as const;
export const SPARK_PROTOCOL_VERSION = 1 as const;
// The V4 wire coexists with the legacy main protocol; the legacy version must not be rewritten for V4 physical framing.
export const SPARK_PROTOCOL_V4_WIRE_VERSION = 3 as const;
export const sparkRuntimeCapabilitiesSchema = z.object({
  highspeedCardOwner: z.boolean().optional(),
  pluginDiscoveryUi: z.boolean().optional(),
  sessionLifecycleWorkspace: z.boolean().optional(),
  sessionDirectorySource: z.boolean().optional(),
  sessionWorkspaceRouting: z.boolean().optional(),
  genUiContext: z.boolean().optional(),
  historyFirst: z.boolean().optional(),
  independentPlanState: z.boolean().optional(),
  /** The CLI recognizes the residency parameter of rowsRange; an old CLI strips it and cold-recovers, and the Host rejects forwarding accordingly. */
  residentRowsRange: z.boolean().optional(),
  /**
   * The CLI supports "session cwd differs from the workspace": createSession.cwd / worktreeCreation,
   * forkAssistant.targetCwd, and cold recovery by the workspace key requested by the Host (docs/git/worktree.md section 9.3).
   * An old CLI silently drops these fields, and the Host decides accordingly whether to open the worktree entry.
   */
  worktreeCwd: z.boolean().optional(),
  /**
   * The CLI recognizes the `{kind:"extension"}` input source (sendText.source, createSession.firstInput.source).
   * An old CLI rejects the whole sendText and silently strips the source from firstInput, and the Host decides accordingly whether it can send messages on behalf of an extension.
   * （apps/spark-cli/docs/design/v2/conversation-input-source.md §7）。
   */
  extensionInputSource: z.boolean().optional(),
  /**
   * The CLI recognizes the comment / agent fields on conversation references (selection annotations). The old CLI's quote schema is not strict,
   * and silently strips these two fields: the user sees the annotation but the model does not receive it, so the App decides accordingly whether to offer the "annotation" entry.
   */
  conversationQuoteComment: z.boolean().optional(),
  /**
   * The CLI recognizes the includeExtensionSummary parameter of plugins/overview, and carries extensionSummary in the store info accordingly
   * (docs/plugins/plugin-publishing.md section 4.3). The schemas of both the parameter and the result are strict: an old CLI rejects the new parameter,
   * and old services reject the new field, so services ask for this field only when they see this bit.
   */
  pluginExtensionSummary: z.boolean().optional(),
});
export const sparkRuntimeCapabilitiesParamsSchema = z
  .object({
    hostCapabilities: z
      .object({
        sessionDirectorySource: z.boolean().optional(),
        sessionWorkspaceRouting: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export const forgeProtocolErrorCodes = {
  sessionUnavailable: -32004,
} as const;

const nonEmptyString = z.string().trim().min(1);
const jsonObjectSchema = z.record(z.string(), z.unknown());
const timestampMsSchema = z.number().int().nonnegative();
const protocolInstantSchema = z.union([timestampMsSchema, nonEmptyString, z.date()]);

// Tool result display is not bound by the model text budget; Node REPL images must be at the Agent/App protocol boundary
// is strictly length-limited, so screenshots do not expand continuous or replayable messages into unbounded payloads.
export const sparkNodeReplImageToolResultDisplaySchema = z
  .object({
    kind: z.literal("node_repl_images"),
    images: z
      .array(
        z
          .object({
            base64: z
              .string()
              .min(1)
              .max(200 * 1024),
            mimeType: z.string().regex(/^image\/[a-z0-9.+-]+$/iu),
          })
          .strict(),
      )
      .min(1)
      .max(2),
    truncated: z.boolean().optional(),
    source: z.literal("browser_turn_end").optional(),
  })
  .strict();

// Likewise: the type-check diagnostics of CreateWorkflow are also a display channel, and must be length-limited at the protocol boundary,
// to avoid a large number of diagnostics expanding continuous/replayable messages into unbounded payloads.
// causalityGraph is already length-limited at the tool output boundary, and the same set of upper bounds is mirrored here (kept consistent with v4 rows).
// The graph vocabulary is deliberately small: step cards + actor lanes + one kind of arrow (runs after, `back` marks only back edges) +
// result markers. The analyzer's kind / certainty / exact / region do not enter the payload.
// The shape that can be obtained statically when a name only takes form at runtime (`` agent(`Researcher${i + 1}`) ``): the literal before the first hole
// (head) and the literal after the last hole (tail). At least one is present, and both are trimmed and contain meaningful characters.
// Bug fix: these two fields landed in contracts and the v4 mirror with 0a8b059f40, and this v3 copy missed them; under .strict()
// a workflow with an interpolated name makes the whole display validation fail and the graph vanish entirely, so this must align field by field with v4.
const sparkWorkflowNamePatternSchema = z
  .object({
    head: z.string().min(1).max(128).optional(),
    tail: z.string().min(1).max(128).optional(),
  })
  .strict();

// One edge = runs after; step edges and phase edges have the same shape, and `back` marks only loop back edges.
const sparkWorkflowEdgeSchema = z
  .object({
    from: z.string().min(1).max(64),
    to: z.string().min(1).max(64),
    back: z.literal(true).optional(),
  })
  .strict();

const sparkCreateWorkflowCausalityGraphDisplaySchema = z
  .object({
    steps: z
      .array(
        z
          .object({
            id: z.string().min(1).max(64),
            // `hole`: the site of an open hole itself (docs/dynamic-workflow/presentation.md "Holes on the timeline"); mirrors v4.
            kind: z.enum(["ask", "world-read", "hole"]),
            label: z.string().min(1).max(128),
            // The static shape of that name when an inline `agent()` receiver makes the label fall back to the fallback string.
            labelPattern: sparkWorkflowNamePatternSchema.optional(),
            line: z.number().int().positive().optional(),
            column: z.number().int().positive().optional(),
            lane: z.string().min(1).max(64),
            lanes: z.array(z.string().min(1).max(64)).max(32).optional(),
            // The site id it was expanded from, appearing only on copies expanded from a may-set lane (the correlation key for the live overlay);
            // adding the field is additive, and old payloads without it still pass .strict().
            source: z.string().min(1).max(64).optional(),
            // The phase the author assigned it to with a `phase("...")` marker.
            // It goes in and out together with the graph's phases / phaseEdges / exits: all present or all absent.
            phase: z.string().min(1).max(64).optional(),
            repeat: z.enum(["stack", "serial"]).optional(),
            // This site was written in by a fill: the value is the site id of that hole; mirrors v4.
            fill: z.string().min(1).max(64).optional(),
          })
          .strict(),
      )
      .max(64),
    lanes: z
      .array(
        z
          .object({
            id: z.string().min(1).max(64),
            name: z.string().min(1).max(128).optional(),
            // The static shape when `name` is absent and the first argument of agent() is a template string with holes; mutually exclusive with name.
            namePattern: sparkWorkflowNamePatternSchema.optional(),
            line: z.number().int().positive().optional(),
            column: z.number().int().positive().optional(),
          })
          .strict(),
      )
      .max(32),
    // Participants and handoffs; mirrors v4.
    participants: z
      .array(
        z
          .object({
            id: z.string().min(1).max(64),
            phase: z.string().min(1).max(64),
            lane: z.string().min(1).max(64),
            steps: z.array(z.string().min(1).max(64)).min(1).max(64),
            member: z
              .object({ index: z.number().int().nonnegative(), of: z.number().int().positive() })
              .strict()
              .optional(),
            many: z.literal(true).optional(),
          })
          .strict(),
      )
      .max(64),
    handoffs: z
      .array(
        sparkWorkflowEdgeSchema
          .extend({ types: z.array(z.string().min(1).max(128)).min(1).max(8).optional() })
          .strict(),
      )
      .max(256),
    // The phase vocabulary: a grouping structure imposed by the author, with the main view using it as nodes. All-or-nothing together with phaseEdges / exits / Step.phase
    // - a script with zero markers has all of them absent, and the UI falls back to the step/lane view accordingly. A phase with zero members is also in the table.
    // `unphased` has no name, and the display name is localized by the UI.
    phases: z
      .array(
        z
          .object({
            id: z.string().min(1).max(64),
            name: z.string().min(1).max(128).optional(),
            line: z.number().int().positive().optional(),
            column: z.number().int().positive().optional(),
            // Other phases still running when this phase was entered (their strands have not joined yet), in phase table order, not including itself,
            // absent when empty. It is a node fact rather than an edge: control was not transferred from there, so it does not enter phaseEdges.
            // The timeline uses it to fold adjacent phases into one forked "band", and the sidebar mini track draws a double-line segment.
            alongside: z.array(z.string().min(1).max(64)).min(1).max(32).optional(),
            // This phase was written in by a fill: the value is the site id of that hole; mirrors v4.
            fill: z.string().min(1).max(64).optional(),
          })
          .strict(),
      )
      .max(32)
      .optional(),
    phaseEdges: z.array(sparkWorkflowEdgeSchema).max(128).optional(),
    // Phase streams (docs/dynamic-workflow/presentation.md "Streams"): data edges whose two ends are alongside each other,
    // only {from, to}: not runs after, not entering phaseEdges, and carrying no back. It goes in and out together with the vocabulary.
    phaseStreams: z
      .array(z.object({ from: z.string().min(1).max(64), to: z.string().min(1).max(64) }).strict())
      .max(128)
      .optional(),
    // Holes still open, in source order (docs/dynamic-workflow/authoring.md "Holes"); mirrors v4.
    holes: z
      .array(
        z
          .object({
            siteId: z.string().min(1).max(64),
            name: z.string().min(1).max(128),
            type: z.string().min(1).max(128),
            phase: z.string().min(1).max(64).optional(),
            tail: z.boolean().optional(),
          })
          .strict(),
      )
      .max(32)
      .optional(),
    // Phases after which control flow can complete normally (the "phase -> result" arrow of the phase view); the group may be an empty array.
    exits: z.array(z.string().min(1).max(64)).max(32).optional(),
    sink: z.array(z.string().min(1).max(64)).max(64).optional(),
    truncated: z.boolean().optional(),
  })
  .strict();

export const sparkCreateWorkflowToolResultDisplaySchema = z
  .object({
    kind: z.literal("create_workflow"),
    ok: z.boolean(),
    errorCount: z.number().int().nonnegative(),
    diagnostics: z
      .array(
        z
          .object({
            line: z.number().int().nonnegative(),
            column: z.number().int().nonnegative(),
            code: z.number().int().nonnegative(),
            message: z.string().min(1).max(2_048),
          })
          .strict(),
      )
      .max(100),
    causalityGraph: sparkCreateWorkflowCausalityGraphDisplaySchema.optional(),
    truncated: z.boolean().optional(),
    // Which hole a FillWorkflowHole row fills (docs/dynamic-workflow/presentation.md "The fill row"); mirrors v4.
    // Reason for the fix: dwf-recursive added the hole fields only to contracts and v4, and v3's .strict() rejected the whole tool.updated,
    // so the desktop v3 subscription dropped CreateWorkflow / FillWorkflowHole results containing holes as invalid events.
    fill: z
      .object({
        siteId: z.string().min(1).max(64),
        name: z.string().min(1).max(128),
        draftPath: z.string().min(1).max(1_024).optional(),
        line: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const sparkToolResultObjectSchema = jsonObjectSchema.superRefine((result, context) => {
  const display = result.display;
  if (typeof display !== "object" || display === null || Array.isArray(display)) {
    return;
  }
  const kind = (display as Record<string, unknown>).kind;
  const schemaByKind: Record<string, z.ZodTypeAny> = {
    node_repl_images: sparkNodeReplImageToolResultDisplaySchema,
    create_workflow: sparkCreateWorkflowToolResultDisplaySchema,
    bash_output: bashOutputDisplaySchema,
  };
  const schema = typeof kind === "string" ? schemaByKind[kind] : undefined;
  if (!schema) return;
  const parsed = schema.safeParse(display);
  if (parsed.success) return;
  for (const issue of parsed.error.issues) {
    context.addIssue({ ...issue, path: ["display", ...issue.path] });
  }
});

export const forgeProtocolRequestIdSchema = z.union([z.string(), z.number().int()]);
export type ForgeProtocolRequestId = z.infer<typeof forgeProtocolRequestIdSchema>;

// Remote history attachments are transported only over the private reverse channel of the existing connection, with a single chunk kept within the RPC frame budget.
export const TOPIC_RESOURCE_RELAY_CHUNK_BYTES = 384 * 1024;
export const TOPIC_RESOURCE_RELAY_CHANNEL = "host-topic-resource";
export const sparkTopicResourceRelayRequestSchema = sparkTopicResourceReadParamsSchema
  .extend({
    workspacePath: z.string().min(1).max(4096),
    workspaceIdentity: z.string().min(1).max(4096),
    remoteSessionId: z.string().min(1).max(256),
    trace: forgeProtocolTraceSchema.optional(),
  })
  .strict();
export type SparkTopicResourceRelayRequest = z.infer<typeof sparkTopicResourceRelayRequestSchema>;
export const sparkTopicResourceRelayKeySchema = sparkTopicResourceCancelParamsSchema;
export const sparkTopicResourceRelayChunkRequestSchema = sparkTopicResourceRelayKeySchema
  .extend({
    index: z.number().int().nonnegative(),
  })
  .strict();
export const sparkTopicResourceRelayMetadataSchema = z
  .object({
    fileName: z.string().min(1).max(1024),
    mime: z.string().min(1).max(256),
    bytes: z.number().int().min(0).max(PROTOCOL_V4_LIMITS.attachmentMaxBytes),
    totalChunks: z
      .number()
      .int()
      .min(0)
      .max(Math.ceil(PROTOCOL_V4_LIMITS.attachmentMaxBytes / TOPIC_RESOURCE_RELAY_CHUNK_BYTES)),
    checksum: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  })
  .strict();
export const sparkTopicResourceRelayChunkSchema = z
  .object({
    dataBase64: z.string().max((TOPIC_RESOURCE_RELAY_CHUNK_BYTES / 3) * 4),
  })
  .strict();

export const forgeProtocolRequestSchema = z
  .object({
    id: forgeProtocolRequestIdSchema,
    method: nonEmptyString,
    params: z.unknown().optional(),
    trace: forgeProtocolTraceSchema.optional(),
  })
  .strict();
export type ForgeProtocolRequest = z.infer<typeof forgeProtocolRequestSchema>;

export const forgeProtocolNotificationSchema = z
  .object({
    method: nonEmptyString,
    params: z.unknown().optional(),
    trace: forgeProtocolTraceSchema.optional(),
  })
  .strict();
export type ForgeProtocolNotification = z.infer<typeof forgeProtocolNotificationSchema>;

export const forgeProtocolResponseSchema = z
  .object({
    id: forgeProtocolRequestIdSchema,
    result: z.unknown(),
  })
  .strict();
export type ForgeProtocolResponse = z.infer<typeof forgeProtocolResponseSchema>;

export const forgeProtocolErrorSchema = z
  .object({
    id: forgeProtocolRequestIdSchema,
    error: z
      .object({
        code: z.number().int(),
        message: nonEmptyString,
        data: z.unknown().optional(),
      })
      .strict(),
  })
  .strict();
export type ForgeProtocolError = z.infer<typeof forgeProtocolErrorSchema>;

export const forgeProtocolMessageSchema = z.union([
  forgeProtocolRequestSchema,
  forgeProtocolNotificationSchema,
  forgeProtocolResponseSchema,
  forgeProtocolErrorSchema,
]);
export type ForgeProtocolMessage = z.infer<typeof forgeProtocolMessageSchema>;

export const forgeProtocolNotifications = {
  pluginStartupDegraded: "startup/pluginsDegraded",
  storageStartup: "startup/storageState",
  providerRuntimeHeadersCancelled: "interaction/providerRuntimeHeadersCancelled",
  mcpTelemetry: "process/mcpTelemetry",
  mcpResourceSamples: "process/mcpResourceSamples",
  toolExecResource: "process/toolExecResource",
  pluginOperationProgress: "plugins/operationProgress",
  processResourceSample: "process/resourceSample",
  processNetworkRequests: "process/networkRequests",
} as const;

export const sparkPluginStartupDegradedSchema = z.object({ reason: z.literal("timeout") }).strict();

/** The startup control plane is independent of the task stream; the database identity must not carry paths/credentials. */
export const forgeStorageStartupStateSchema = z
  .object({
    schemaVersion: z.literal(1),
    attemptId: z.string().min(1).max(128),
    sequence: z.number().int().positive(),
    databaseId: z.string().min(1).max(128),
    databaseKind: z.enum(["session", "tasks-index"]),
    phase: z.enum(["checking", "waiting_for_lock", "migrating", "committing", "ready", "failed"]),
    // Includes the optional lastAppliedMigrationId inside the lock and before the version SQL; old notifications can still be parsed.
    migration: databaseMigrationFactsSchema.optional(),
    elapsedMs: z.number().nonnegative().finite(),
    completed: z.number().int().nonnegative().optional(),
    total: z.number().int().nonnegative().optional(),
    errorCode: databaseStartupErrorCodeSchema.optional(),
    ...databaseStartupErrorDetailsSchema.shape,
  })
  .strict()
  .superRefine((state, context) => {
    if (state.phase === "failed" && !state.errorCode)
      context.addIssue({ code: "custom", message: "failed requires errorCode" });
  });
export type SparkStorageStartupState = z.infer<typeof forgeStorageStartupStateSchema>;

const sparkMcpTelemetryPlatformSchema = z.enum([
  "aix",
  "android",
  "darwin",
  "freebsd",
  "haiku",
  "linux",
  "netbsd",
  "openbsd",
  "sunos",
  "win32",
  "cygwin",
]);
const sparkMcpTelemetryArchSchema = z.enum([
  "arm",
  "arm64",
  "ia32",
  "loong64",
  "mips",
  "mipsel",
  "ppc",
  "ppc64",
  "riscv64",
  "s390",
  "s390x",
  "x64",
]);
const sparkMcpTelemetryBaseSchema = z
  .object({
    arch: sparkMcpTelemetryArchSchema,
    occurredAt: z.number().int().nonnegative(),
    platform: sparkMcpTelemetryPlatformSchema,
  })
  .strict();
const sparkMcpProcessTelemetryBaseShape = {
  mcpId: z
    .string()
    .regex(
      /^(?:builtin:(?:[A-Za-z0-9._~-]|%[0-9A-F]{2})+(?::(?:[A-Za-z0-9._~-]|%[0-9A-F]{2})+)*|(?:plugin|custom):[a-f0-9]{12})$/,
    ),
  mcpInstanceId: nonEmptyString,
  mcpIsolation: z.enum(["session", "workspace"]),
  mcpSource: z.enum(["builtin", "plugin", "custom"]),
} as const;

export const sparkMcpTelemetryEventSchema = z.discriminatedUnion("kind", [
  sparkMcpTelemetryBaseSchema
    .extend({
      kind: z.literal("process_start"),
      ...sparkMcpProcessTelemetryBaseShape,
    })
    .strict(),
  sparkMcpTelemetryBaseSchema
    .extend({
      kind: z.literal("process_crash"),
      ...sparkMcpProcessTelemetryBaseShape,
      affectedSessionCount: z.number().int().nonnegative().max(10_000),
      exitCode: z.number().int().nullable(),
      signal: nonEmptyString.nullable(),
      uptimeMs: z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER),
    })
    .strict(),
  sparkMcpTelemetryBaseSchema
    .extend({
      kind: z.literal("session_startup"),
      configuredCount: z.number().int().nonnegative().max(10_000),
      connectedCount: z.number().int().nonnegative().max(10_000),
      failedCount: z.number().int().nonnegative().max(10_000),
      processCount: z.number().int().nonnegative().max(10_000),
      sessionId: nonEmptyString,
    })
    .strict(),
  sparkMcpTelemetryBaseSchema
    .extend({
      kind: z.literal("memory"),
      ...sparkMcpProcessTelemetryBaseShape,
      memoryKb: z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER),
      memoryScope: z.enum(["process_tree", "direct_process"]),
      orphanSuspected: z.boolean(),
      ownerSessionCount: z.number().int().nonnegative().max(10_000),
      unownedSeconds: z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER),
    })
    .strict(),
]);
export type SparkMcpTelemetryEvent = z.infer<typeof sparkMcpTelemetryEventSchema>;

/** MCP is probed only once every five minutes, and the period is shared by the producer and the device total expiry criterion. */
export const SPARK_MCP_RESOURCE_SAMPLE_INTERVAL_MS = 5 * 60_000;

export const sparkMcpResourceSampleSchema = z
  .object({
    mcpId: sparkMcpProcessTelemetryBaseShape.mcpId,
    instanceToken: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
    sampledAt: z.number().int().nonnegative(),
    intervalMs: z.number().finite().positive(),
    processCount: z.number().int().positive().max(100_000),
    rssKbTotal: z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER),
    rssKbMaxProcess: z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER),
    cpuTimeMsDelta: z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER),
    uptimeMinutes: z.number().int().nonnegative(),
    platform: sparkMcpTelemetryPlatformSchema,
    arch: sparkMcpTelemetryArchSchema,
    logicalCpuCount: z.number().int().positive().max(4_096),
    totalMemoryGb: z.number().int().nonnegative().max(1_048_576),
  })
  .strict();
export type SparkMcpResourceSample = z.infer<typeof sparkMcpResourceSampleSchema>;
// Notification input is bounded; main also enforces the event quota per 32 MCP groups per reporting window.
export const sparkMcpResourceSamplesSchema = z.array(sparkMcpResourceSampleSchema).max(1_024);

export const BASH_RESOURCE_SAMPLE_INTERVAL_MS = 15_000;
export const BASH_RESOURCE_MAX_SAMPLES = 20;

/** The bounded completion fact of a Bash child process; commands, paths and session identifiers are forbidden from entering the telemetry side channel. */
export const sparkToolExecResourceSchema = z
  .object({
    // The same completion fact may be forwarded through multiple Hosts; the random identifier is only for main's dedup, and old CLIs missing the field remain compatible.
    completionToken: z.string().uuid().optional(),
    platform: sparkMcpTelemetryPlatformSchema,
    toolName: z.literal("bash"),
    durationMs: z.number().finite().min(BASH_RESOURCE_SAMPLE_INTERVAL_MS),
    exitKind: z.enum(["completed", "timeout", "killed", "error"]),
    treeRssKbPeak: z.number().finite().nonnegative().optional(),
    treeCpuTimeMs: z.number().finite().nonnegative().optional(),
    sampleCount: z.number().int().nonnegative().max(BASH_RESOURCE_MAX_SAMPLES),
    cliRssKb: z.number().finite().nonnegative(),
    systemFreeMemoryKb: z.number().finite().nonnegative(),
  })
  .strict();
export type SparkToolExecResource = z.infer<typeof sparkToolExecResourceSchema>;

export const forgeProcessResourceSampleSchema = z
  .object({
    platform: z.enum([
      "aix",
      "android",
      "darwin",
      "freebsd",
      "haiku",
      "linux",
      "netbsd",
      "openbsd",
      "sunos",
      "win32",
      "cygwin",
    ]),
    arch: z.enum([
      "arm",
      "arm64",
      "ia32",
      "loong64",
      "mips",
      "mipsel",
      "ppc",
      "ppc64",
      "riscv64",
      "s390",
      "s390x",
      "x64",
    ]),
    logicalCpuCount: z.number().int().positive().max(4_096),
    intervalMs: z
      .number()
      .int()
      .positive()
      .max(7 * 24 * 60 * 60 * 1_000),
    cpuCores: z.number().finite().nonnegative().max(4_096),
    cpuPercent: z.number().finite().nonnegative().max(100_000),
    rssKb: z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER),
    /**
     * The following four items are new telemetry fields, all optional: samples sent by an old CLI still pass validation, so the
     * **protocol handshake version number is not incremented** (the handshake version is a compatibility switch, not a field version).
     */
    heapUsedKb: z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    uptimeMinutes: z
      .number()
      .int()
      .nonnegative()
      .max(10 * 365 * 24 * 60)
      .optional(),
    totalMemoryGb: z.number().int().nonnegative().max(1_048_576).optional(),
    /**
     * An instance identifier randomly generated when the CLI process starts, used only by the app-side main to count "how many CLI processes are alive at once"
     * and "the largest single-process RSS". It does not enter ARMS attributes and contains no pid. Tightening the character set is the mechanical guarantee of the privacy red line:
     * content such as paths and workspace identifiers cannot pass validation.
     */
    instanceToken: z
      .string()
      .regex(/^[A-Za-z0-9_-]{8,64}$/)
      .optional(),
  })
  .strict();
export type SparkProcessResourceSample = z.infer<typeof forgeProcessResourceSampleSchema>;

export const sparkProcessChildProcessesParamsSchema = z.object({}).strict();
export const sparkProcessChildProcessSchema = z
  .object({
    pid: z.number().int().positive(),
    serverName: nonEmptyString,
    mcpSource: z.enum(["builtin", "plugin", "custom"]),
    /** The plugin name of an official/third-party plugin (the name in `plugin:<name>:<key>`, or the plugin corresponding to the official host MCP); custom has no */
    pluginName: nonEmptyString.optional(),
  })
  .strict();
export const sparkProcessChildProcessesResultSchema = z
  .object({
    processes: z.array(sparkProcessChildProcessSchema).max(10_000),
  })
  .strict();
export type SparkProcessChildProcess = z.infer<typeof sparkProcessChildProcessSchema>;
export type SparkProcessChildProcessesResult = z.infer<
  typeof sparkProcessChildProcessesResultSchema
>;

export type SparkDeliveryKind = z.infer<typeof sparkDeliveryKindSchema>;
// TurnStarted and the persistent message must share the same source vocabulary; otherwise a live event can pass while a cold
// message is rejected at the app/agent boundary, splitting continuous/replayable semantics.
// The persistent message and input reuse the same source schema; agent_listing_delta is only provider context and does not trigger a new turn.
const sparkTurnInputSourceSchema = legacyZcodeSyntheticUserMessageSourceSchema;
export const sparkSessionPersistenceSchema = z.enum(["immediate", "deferred"]);
export type SparkSessionPersistence = z.infer<typeof sparkSessionPersistenceSchema>;
export type SparkWorkspaceRef = z.infer<typeof forgeWorkspaceRefSchema>;
export const sparkPermissionOptionSchema = z
  .object({
    optionId: nonEmptyString,
    kind: nonEmptyString,
    name: nonEmptyString,
    description: z.string().optional(),
    response: sparkPermissionResponseSchema,
  })
  .strict();

const forgeProtocolMcpEntrySchema = z
  .object({
    name: nonEmptyString,
    value: z.string(),
  })
  .strict();

const forgeProtocolMcpOAuthSchema = z.union([
  z
    .object({
      type: z.literal("client_credentials"),
      clientId: nonEmptyString,
      clientSecret: nonEmptyString,
      clientName: nonEmptyString.optional(),
      scope: z.string().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("authorization_code"),
      clientId: nonEmptyString.optional(),
      clientSecret: nonEmptyString.optional(),
      clientName: nonEmptyString.optional(),
      redirectPath: nonEmptyString.optional(),
      scope: z.string().optional(),
    })
    .strict(),
]);

export const forgeProtocolMcpServerSchema = z.union([
  z
    .object({
      name: nonEmptyString,
      scope: z.enum(["user", "workspace"]).optional(),
      command: nonEmptyString,
      cwd: nonEmptyString.optional(),
      args: z.array(z.string()),
      env: z.array(forgeProtocolMcpEntrySchema),
      isolation: z.enum(["session", "workspace"]).optional(),
      protocolVersion: z.enum(["legacy", "auto", "2026-07-28"]).optional(),
      alwaysLoad: z.boolean().optional(),
      timeoutMs: z.number().int().positive().optional(),
    })
    .strict(),
  z
    .object({
      name: nonEmptyString,
      scope: z.enum(["user", "workspace"]).optional(),
      type: z.enum(["http", "sse"]),
      url: nonEmptyString,
      headers: z.array(forgeProtocolMcpEntrySchema),
      oauth: forgeProtocolMcpOAuthSchema.optional(),
      isolation: z.enum(["session", "workspace"]).optional(),
      protocolVersion: z.enum(["legacy", "auto", "2026-07-28"]).optional(),
      alwaysLoad: z.boolean().optional(),
      timeoutMs: z.number().int().positive().optional(),
    })
    .strict(),
]);
export type ForgeProtocolMcpServer = z.infer<typeof forgeProtocolMcpServerSchema>;

export const sparkMcpServerStatusKindSchema = z.enum([
  "connecting",
  "connected",
  "disabled",
  "disconnected",
  "failed",
  "untrusted",
]);
export const MCP_SERVER_FAILURE_KINDS = [
  "config_invalid",
  "runtime_unavailable",
  "process_start_failed",
  "network_unreachable",
  "connection_timeout",
  "protocol_negotiation_failed",
  "tool_list_failed",
  "unexpected_disconnect",
  "oauth_authorization_failed",
  "official_origin_untrusted",
  "not_authenticated",
  "coding_plan_required",
  "server_not_found",
  "server_unavailable",
  "rate_limited",
  "server_internal_error",
  "protocol_error",
  "status_unavailable",
  "connection_failed",
] as const;
export const mcpServerFailureKindSchema = z.enum(MCP_SERVER_FAILURE_KINDS);
export type McpServerFailureKind = z.infer<typeof mcpServerFailureKindSchema>;
export const workspaceMcpTrustReviewSchema = z
  .object({
    declarationDigest: z.string().regex(/^[a-f0-9]{64}$/u),
    sourcePaths: z.array(nonEmptyString),
    display: z.string(),
    trusted: z.boolean(),
    configuredEnabled: z.boolean(),
    transport: z.enum(["stdio", "http", "sse"]),
  })
  .strict();
export type WorkspaceMcpTrustReview = z.infer<typeof workspaceMcpTrustReviewSchema>;
export const sparkWorkspaceMcpTrustParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    serverName: nonEmptyString,
    declarationDigest: z.string().regex(/^[a-f0-9]{64}$/u),
    trusted: z.boolean(),
  })
  .strict();
export const sparkWorkspaceMcpTrustResultSchema = z
  .object({
    accepted: z.boolean(),
    reasonCode: z
      .enum(["workspace_mcp_declaration_changed", "workspace_mcp_trust_unavailable"])
      .optional(),
  })
  .strict();
export type SparkWorkspaceMcpTrustResult = z.infer<typeof sparkWorkspaceMcpTrustResultSchema>;
export const sparkMcpServerStatusSnapshotSchema = z
  .object({
    status: sparkMcpServerStatusKindSchema,
    workspaceTrust: workspaceMcpTrustReviewSchema.optional(),
    transport: z.enum(["stdio", "http", "sse"]),
    toolCount: z.number().int().nonnegative(),
    updatedAt: nonEmptyString,
    error: z.string().optional(),
    failureKind: mcpServerFailureKindSchema.optional(),
    serverRequestId: nonEmptyString.optional(),
    protocolEra: z.enum(["legacy", "modern"]).optional(),
    authorization: z
      .object({
        type: z.literal("oauth_authorization_code"),
        authorizationUrl: nonEmptyString,
        startedAt: nonEmptyString,
      })
      .strict()
      .optional(),
  })
  .strict();
export type SparkMcpServerStatusSnapshot = z.infer<typeof sparkMcpServerStatusSnapshotSchema>;

export const sparkMcpListModeSchema = z.enum(["connect", "status"]);
export type SparkMcpListMode = z.infer<typeof sparkMcpListModeSchema>;

export const sparkMcpListParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    mcpServers: z.array(forgeProtocolMcpServerSchema).optional(),
    mode: sparkMcpListModeSchema.default("connect"),
  })
  .strict();
export const sparkMcpListResultSchema = z
  .object({
    statuses: z.record(z.string(), sparkMcpServerStatusSnapshotSchema),
  })
  .strict();
export type SparkMcpListResult = z.infer<typeof sparkMcpListResultSchema>;

// Plugin UI: UI-initiated MCP resource reads and tool calls,
// restricted to server ownership by pluginId, and the agent side fails closed.
export const sparkMcpUiOpenInstanceParamsSchema = z
  .object({
    accountContext: z.string().max(256).optional(),
    workspace: forgeWorkspaceRefSchema,
    sessionId: nonEmptyString,
    pluginId: nonEmptyString,
    serverName: nonEmptyString,
    scopeId: nonEmptyString.max(4096),
    resourceUri: nonEmptyString.max(2048),
    ownerWebContentsId: z.number().int().positive(),
  })
  .strict();
export const sparkMcpUiOpenInstanceResultSchema = mcpAppInstanceSchema;
export type SparkMcpUiOpenInstanceParams = z.infer<typeof sparkMcpUiOpenInstanceParamsSchema>;
const sparkMcpUiPluginScopeShape = {
  instance: mcpAppInstanceSchema,

  workspace: forgeWorkspaceRefSchema,
  sessionId: nonEmptyString,
  pluginId: nonEmptyString,
  serverName: nonEmptyString,
};
export const sparkMcpUiCloseInstanceParamsSchema = z
  .object({ ...sparkMcpUiPluginScopeShape, onlyIfIdle: z.boolean().optional() })
  .strict();
export const sparkMcpUiCloseInstanceResultSchema = z.object({ closed: z.boolean() }).strict();
export const sparkMcpReadResourceParamsSchema = z
  .object({ ...sparkMcpUiPluginScopeShape, uri: nonEmptyString.max(2048) })
  .strict();
export type SparkMcpReadResourceParams = z.infer<typeof sparkMcpReadResourceParamsSchema>;
export const sparkMcpResourceContentSchema = z
  .object({
    uri: z.string(),
    mimeType: z.string().optional(),
    text: z.string().optional(),
    blob: z.string().optional(),
    _meta: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export const sparkMcpReadResourceResultSchema = z
  .object({ contents: z.array(sparkMcpResourceContentSchema) })
  .strict();
export type SparkMcpReadResourceResult = z.infer<typeof sparkMcpReadResourceResultSchema>;

/**
 * A proxy for the `resources/read` initiated by the plugin page.
 * Same shape of parameters as `mcp/readResource` (the host fetching ui:// HTML), but the result drops `_meta` and is bound by the 8 MiB limit and the mimeType allowlist.
 */
export const sparkMcpUiReadResourceParamsSchema = sparkMcpReadResourceParamsSchema;
export type SparkMcpUiReadResourceParams = z.infer<typeof sparkMcpUiReadResourceParamsSchema>;
export const sparkMcpUiResourceContentSchema = z
  .object({
    uri: z.string(),
    mimeType: z.string().optional(),
    text: z.string().optional(),
    blob: z.string().optional(),
  })
  .strict();
export const sparkMcpUiReadResourceResultSchema = z
  .object({ contents: z.array(sparkMcpUiResourceContentSchema) })
  .strict();
export type SparkMcpUiReadResourceResult = z.infer<typeof sparkMcpUiReadResourceResultSchema>;

export const sparkMcpUiSamplingParamsSchema = z
  .object({
    ...sparkMcpUiPluginScopeShape,
    operationId: nonEmptyString.max(128),
    request: mcpAppsSamplingParamsSchema,
  })
  .strict();
export const sparkMcpUiCancelSamplingParamsSchema = z
  .object({ ...sparkMcpUiPluginScopeShape, operationId: nonEmptyString.max(128) })
  .strict();
export const sparkMcpUiSamplingResultSchema = mcpAppsSamplingResultSchema;
export type SparkMcpUiSamplingParams = z.infer<typeof sparkMcpUiSamplingParamsSchema>;
export type SparkMcpUiCancelSamplingParams = z.infer<typeof sparkMcpUiCancelSamplingParamsSchema>;

export const sparkMcpUiCallToolParamsSchema = z
  .object({
    ...sparkMcpUiPluginScopeShape,
    toolName: nonEmptyString,
    arguments: z.record(z.string(), z.unknown()).optional(),
    /** The call id generated by the host, used with `mcp/uiCancelCall` to cancel an in-progress call. */
    callId: nonEmptyString.max(128),
  })
  .strict();
export type SparkMcpUiCallToolParams = z.infer<typeof sparkMcpUiCallToolParamsSchema>;
/** Cancels a page-initiated tool call (card unmount, session switch); on the agent side it aborts to the MCP client. */
export const sparkMcpUiCancelCallParamsSchema = z
  .object({ ...sparkMcpUiPluginScopeShape, callId: nonEmptyString.max(128) })
  .strict();
export type SparkMcpUiCancelCallParams = z.infer<typeof sparkMcpUiCancelCallParamsSchema>;
export const sparkMcpUiCancelCallResultSchema = z.object({ cancelled: z.boolean() }).strict();
export type SparkMcpUiCancelCallResult = z.infer<typeof sparkMcpUiCancelCallResultSchema>;
/** A proxy for the page-initiated resources/list, resources/templates/list, subscribe and unsubscribe. */
export const sparkMcpUiListResourcesParamsSchema = z
  .object({ ...sparkMcpUiPluginScopeShape, cursor: nonEmptyString.max(2048).optional() })
  .strict();
export type SparkMcpUiListResourcesParams = z.infer<typeof sparkMcpUiListResourcesParamsSchema>;
const sparkMcpUiResourceDescriptorSchema = z
  .object({
    uri: z.string(),
    name: z.string().optional(),
    title: z.string().optional(),
    description: z.string().optional(),
    mimeType: z.string().optional(),
    // The standard fields of an MCP Resource; the spec puts resource-level csp / prefersBorder here, and the host falls back to it when an HTML item lacks _meta.
    _meta: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export const sparkMcpUiListResourcesResultSchema = z
  .object({
    resources: z.array(sparkMcpUiResourceDescriptorSchema),
    nextCursor: z.string().optional(),
  })
  .strict();
export type SparkMcpUiListResourcesResult = z.infer<typeof sparkMcpUiListResourcesResultSchema>;
export const sparkMcpUiListResourceTemplatesResultSchema = z
  .object({
    resourceTemplates: z.array(
      z
        .object({
          uriTemplate: z.string(),
          name: z.string().optional(),
          title: z.string().optional(),
          description: z.string().optional(),
          mimeType: z.string().optional(),
        })
        .strict(),
    ),
    nextCursor: z.string().optional(),
  })
  .strict();
export type SparkMcpUiListResourceTemplatesResult = z.infer<
  typeof sparkMcpUiListResourceTemplatesResultSchema
>;
/** Subscriber identity = session + sandbox scope + instance generation (initId); dispose unsubscribes only this generation, and a new instance is unaffected. */
export const sparkMcpUiResourceSubscriptionParamsSchema = z
  .object({
    ...sparkMcpUiPluginScopeShape,
    scopeId: nonEmptyString.max(256),
    generation: z.number().int().nonnegative(),
    uri: nonEmptyString.max(2048),
  })
  .strict();
export type SparkMcpUiResourceSubscriptionParams = z.infer<
  typeof sparkMcpUiResourceSubscriptionParamsSchema
>;
export const sparkMcpUiResourceSubscriptionResultSchema = z.object({}).strict();
/**
 * App-Provided Tools: instance identity = session + sandbox scope + generation (the same triple as the resource subscription).
 * Registration replaces the whole by instance; call claim / return is idempotent by callId.
 */
const sparkMcpUiAppToolInstanceShape = {
  ...sparkMcpUiPluginScopeShape,
  scopeId: nonEmptyString.max(256),
  generation: z.number().int().nonnegative(),
};
export const sparkMcpUiRegisterAppToolsParamsSchema = z
  .object({
    ...sparkMcpUiAppToolInstanceShape,
    tools: z.array(mcpAppsAppToolDescriptorSchema).max(MCP_APPS_APP_TOOLS_MAX_PER_INSTANCE),
  })
  .strict();
export type SparkMcpUiRegisterAppToolsParams = z.infer<
  typeof sparkMcpUiRegisterAppToolsParamsSchema
>;
export const sparkMcpUiRegisterAppToolsResultSchema = z
  .object({ tools: z.array(z.object({ name: z.string(), modelName: z.string() }).strict()) })
  .strict();
export type SparkMcpUiRegisterAppToolsResult = z.infer<
  typeof sparkMcpUiRegisterAppToolsResultSchema
>;
export const sparkMcpUiUnregisterAppToolsParamsSchema = z
  .object(sparkMcpUiAppToolInstanceShape)
  .strict();
export type SparkMcpUiUnregisterAppToolsParams = z.infer<
  typeof sparkMcpUiUnregisterAppToolsParamsSchema
>;
export const sparkMcpUiUnregisterAppToolsResultSchema = z
  .object({ removed: z.number().int().nonnegative() })
  .strict();
export type SparkMcpUiUnregisterAppToolsResult = z.infer<
  typeof sparkMcpUiUnregisterAppToolsResultSchema
>;
export const sparkMcpUiClaimAppToolCallParamsSchema = z
  .object({
    ...sparkMcpUiAppToolInstanceShape,
    callId: nonEmptyString.max(MCP_APPS_APP_TOOL_CALL_ID_MAX_CHARS),
  })
  .strict();
export type SparkMcpUiClaimAppToolCallParams = z.infer<
  typeof sparkMcpUiClaimAppToolCallParamsSchema
>;
export const sparkMcpUiAppToolAcceptedResultSchema = z.object({ accepted: z.boolean() }).strict();
export type SparkMcpUiAppToolAcceptedResult = z.infer<typeof sparkMcpUiAppToolAcceptedResultSchema>;
export const sparkMcpUiResolveAppToolCallParamsSchema = z
  .object({
    ...sparkMcpUiAppToolInstanceShape,
    callId: nonEmptyString.max(MCP_APPS_APP_TOOL_CALL_ID_MAX_CHARS),
    result: mcpAppsAppToolCallResultSchema.optional(),
    error: z
      .object({ message: z.string().max(MCP_APPS_APP_TOOL_ERROR_MESSAGE_MAX_CHARS) })
      .strict()
      .optional(),
  })
  .strict()
  .refine((value) => (value.result === undefined) !== (value.error === undefined), {
    message: "exactly one of result or error is required",
  });
export type SparkMcpUiResolveAppToolCallParams = z.infer<
  typeof sparkMcpUiResolveAppToolCallParamsSchema
>;
export const sparkMcpUiCallToolResultSchema = z
  .object({
    content: z.array(z.record(z.string(), z.unknown())),
    structuredContent: z.unknown().optional(),
    isError: z.boolean().optional(),
    _meta: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type SparkMcpUiCallToolResult = z.infer<typeof sparkMcpUiCallToolResultSchema>;

export const sparkSessionImportMessageSchema = z
  .object({
    role: z.enum(["user", "assistant"]),
    content: z.string(),
    timestamp: timestampMsSchema.optional(),
  })
  .strict();
export type SparkSessionImportMessage = z.infer<typeof sparkSessionImportMessageSchema>;

export const sparkSessionImportHistorySchema = z.discriminatedUnion("source", [
  z
    .object({
      source: z.literal("claudeCode"),
      title: z.string().optional(),
      createdAt: timestampMsSchema.optional(),
      updatedAt: timestampMsSchema.optional(),
      messages: z.array(sparkSessionImportMessageSchema).min(1),
    })
    .strict(),
  z
    .object({
      source: z.literal("sharedContext"),
      title: z.string().trim().min(1),
      createdAt: timestampMsSchema.optional(),
      markdown: z.string().min(1),
      provenance: z
        .object({
          shareId: z.string().trim().min(1),
          contextId: z.string().trim().min(1).optional(),
          shareUrl: z.string().url().optional(),
          status: z.enum(["pending", "reserved", "attached", "discarded"]).optional(),
          projectionSha256: z.string().regex(/^[0-9a-f]{64}$/u),
          artifactSetSha256: z.string().regex(/^[0-9a-f]{64}$/u),
          formatterVersion: z.literal(1),
          markdownSha256: z.string().regex(/^[0-9a-f]{64}$/u),
          installedArtifacts: z.array(
            z
              .object({
                artifactId: z.string().trim().min(1),
                workspaceRelativePath: z.string().trim().min(1),
              })
              .strict(),
          ),
        })
        .strict(),
    })
    .strict(),
]);
export type SparkSessionImportHistory = z.infer<typeof sparkSessionImportHistorySchema>;

export const sparkThoughtLevelOptionSchema = z
  .object({
    value: nonEmptyString,
    label: nonEmptyString,
    description: z.string().optional(),
  })
  .strict();
export const sparkModelReasoningOptionsSchema = z
  .object({
    levels: z.array(sparkThoughtLevelOptionSchema),
    defaultLevel: nonEmptyString.optional(),
  })
  .strict();
export type SparkModelReasoningOptions = z.infer<typeof sparkModelReasoningOptionsSchema>;

export const sparkModelFormatPropertiesSchema = completeModelPropertiesDataSchema.pick({
  inputFormat: true,
  outputFormat: true,
});
export type SparkModelFormatProperties = z.infer<typeof sparkModelFormatPropertiesSchema>;

export const sparkModelOptionSchema = z
  .object({
    ref: modelSelectionSchema,
    label: nonEmptyString,
    providerLabel: nonEmptyString.optional(),
    description: z.string().optional(),
    contextWindow: z.number().int().positive().optional(),
    maxOutputTokens: z.number().int().positive().optional(),
    reasoning: sparkModelReasoningOptionsSchema.optional(),
    properties: sparkModelFormatPropertiesSchema,
    disabledReason: z.string().optional(),
  })
  .strict();
export type SparkModelOption = z.infer<typeof sparkModelOptionSchema>;

export const sparkAccountAccessSchema = z.discriminatedUnion("planKind", [
  z
    .object({
      type: z.literal("zhipu-account"),
      family: z.enum(["zai", "bigmodel"]),
      planKind: z.literal("start-plan"),
    })
    .strict(),
  z
    .object({
      type: z.literal("zhipu-account"),
      family: z.enum(["zai", "bigmodel"]),
      planKind: z.literal("individual-coding-plan"),
    })
    .strict(),
  z
    .object({
      type: z.literal("zhipu-account"),
      family: z.enum(["zai", "bigmodel"]),
      planKind: z.literal("team-coding-plan"),
      productId: nonEmptyString,
      organizationId: nonEmptyString,
      projectId: nonEmptyString,
    })
    .strict(),
]);
export type SparkAccountAccess = z.infer<typeof sparkAccountAccessSchema>;

/** The account access category pinned by the Active Model; the current product and Team scope are resolved by the account service at request time. */
export const sparkProviderAccountAccessSchema = z
  .object({
    type: z.literal("zhipu-account"),
    accountType: z.enum(["zai", "bigmodel"]),
    // `highspeed` refers to the account access category of the acceleration card (hidden Provider + signature-free gateway), and has nothing to do with the model name
    // GLM-5.1-Highspeed, only coinciding in wording. See docs/highspeed/highspeed-access-mode-migration.md.
    mode: z.enum([
      "start-plan",
      "individual-coding-plan",
      "team-coding-plan",
      "off-peak",
      "highspeed",
    ]),
    entitled: z.boolean(),
  })
  .strict();
export type SparkProviderAccountAccess = z.infer<typeof sparkProviderAccountAccessSchema>;

export type SparkSessionMode = z.infer<typeof sparkSessionModeSchema>;
export type SparkSessionKind = z.infer<typeof sparkSessionKindSchema>;
export type SparkSessionGoal = z.infer<typeof sparkSessionGoalSchema>;

export const sparkSessionTodoItemSchema = z
  .object({
    content: nonEmptyString,
    status: z.enum(["pending", "in_progress", "completed"]),
    priority: z.enum(["high", "medium", "low"]),
  })
  .strict();
export const sparkSessionGoalStatsSchema = z
  .object({
    timeUsedSeconds: z.number().int().nonnegative(),
    tokensUsed: z.number().int().nonnegative(),
    tokenBudget: z.number().int().positive().nullable(),
    contextUsed: z.number().int().nonnegative(),
    contextWindow: z.number().int().nonnegative(),
    toolCallCount: z.number().int().nonnegative(),
    iterationCount: z.number().int().nonnegative(),
  })
  .strict();
export type SparkSessionGoalStats = z.infer<typeof sparkSessionGoalStatsSchema>;
export type SparkSessionGoalVerification = z.infer<typeof sparkSessionGoalVerificationSchema>;
export type SparkSessionGoalVerificationTimeline = z.infer<
  typeof sparkSessionGoalVerificationTimelineSchema
>;

export const sparkSessionTodoGroupSchema = z
  .object({
    id: nonEmptyString,
    source: z.enum(["goal_iteration", "session"]),
    goalIteration: z.number().int().positive().optional(),
    targetId: nonEmptyString.optional(),
    startedAt: timestampMsSchema.optional(),
    updatedAt: timestampMsSchema.optional(),
    todos: z.array(sparkSessionTodoItemSchema),
  })
  .strict();
export type SparkSessionTodoGroup = z.infer<typeof sparkSessionTodoGroupSchema>;

export const sparkSessionSettingsStateSchema = z
  .object({
    model: z
      .object({
        // Unbound is a legitimate recovery state; a model must not be forged or history reading blocked just to satisfy the protocol.
        current: modelSelectionSchema.optional(),
        available: z.array(sparkModelOptionSchema),
        lastUsed: modelSelectionSchema.optional(),
      })
      .strict(),
    thoughtLevel: z
      .object({
        enabled: z.boolean(),
        current: nonEmptyString.optional(),
        defaultLevel: nonEmptyString.optional(),
        available: z.array(sparkThoughtLevelOptionSchema),
      })
      .strict(),
    mode: z
      .object({
        current: sparkSessionModeSchema,
      })
      .strict(),
    permission: z
      .object({
        mode: sparkSessionModeSchema.optional(),
        rulesRevision: z.number().int().nonnegative().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type SparkSessionSettingsState = z.infer<typeof sparkSessionSettingsStateSchema>;
export const sparkPendingPermissionSchema = z
  .object({
    requestId: nonEmptyString,
    toolCallId: nonEmptyString,
    toolName: nonEmptyString,
    reason: z.string(),
    riskLevel: z.enum(["low", "medium", "high", "critical"]),
    input: z.unknown().optional(),
    origin: sparkInteractionRequestOriginSchema.optional(),
    options: z.array(sparkPermissionOptionSchema).min(1),
    requestedAt: timestampMsSchema,
  })
  .strict();
export type SparkPendingPermission = z.infer<typeof sparkPendingPermissionSchema>;

export const sparkActiveToolCallSchema = z
  .object({
    toolCallId: nonEmptyString,
    toolName: nonEmptyString,
    status: z.enum(["pending", "running", "completed", "failed", "denied"]),
    startedAt: timestampMsSchema.optional(),
  })
  .strict();
export type SparkActiveToolCall = z.infer<typeof sparkActiveToolCallSchema>;

export const sparkSessionProjectionSchema = z
  .object({
    sessionId: nonEmptyString,
    status: sparkSessionStatusSchema,
    mode: sparkSessionModeSchema,
    turnCount: z.number().int().nonnegative(),
    totalTokenCount: z.number().int().nonnegative(),
    contextUsed: z.number().int().nonnegative(),
    contextWindow: z.number().int().nonnegative(),
    currentTurnId: nonEmptyString.optional(),
    pendingPermissions: z.array(sparkPendingPermissionSchema),
    activeToolCalls: z.array(sparkActiveToolCallSchema),
    backgroundJobs: z.array(jsonObjectSchema),
    target: sparkSessionGoalSchema.nullable().optional(),
    lastError: z
      .object({
        type: nonEmptyString,
        code: nonEmptyString.optional(),
        message: nonEmptyString,
        detail: z.string().optional(),
        attribution: errorAttributionSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type SparkSessionProjection = z.infer<typeof sparkSessionProjectionSchema>;
export type SparkToolState = z.infer<typeof sparkToolStateSchema>;
export const sparkSlashCommandSchema = z
  .object({
    name: nonEmptyString,
    description: z.string(),
    inputHint: z.string().optional(),
    source: z.enum(["builtin", "custom"]).optional(),
  })
  .strict();
export type SparkSessionApiRetryStatus = z.infer<typeof sparkSessionApiRetryStatusSchema>;
export type SparkSessionContextUsage = z.infer<typeof sparkSessionContextUsageSchema>;
export const sparkModelStreamingKindSchema = z.enum([
  "start",
  "finish",
  "error",
  "text_start",
  "text_delta",
  "text_end",
  "reasoning_start",
  "reasoning_delta",
  "reasoning_end",
  "tool_input_start",
  "tool_input_delta",
  "tool_input_end",
  "tool_call",
]);
export const sparkModelStreamingEventPayloadSchema = z
  .object({
    assistantMessageId: z.string().optional(),
    delta: z.string().optional(),
    done: z.boolean().optional(),
    input: z.unknown().optional(),
    kind: sparkModelStreamingKindSchema,
    partId: z.string().optional(),
    providerExecuted: z.boolean().optional(),
    toolCallId: z.string().optional(),
    toolName: z.string().optional(),
  })
  .strict();
export const sparkSessionStateSnapshotSchema = z
  .object({
    protocol: z
      .object({
        name: z.literal(SPARK_PROTOCOL_NAME),
        version: z.literal(SPARK_PROTOCOL_VERSION),
      })
      .strict(),
    session: sparkSessionInfoSchema,
    settings: sparkSessionSettingsStateSchema,
    projection: sparkSessionProjectionSchema,
    runtime: sparkSessionRuntimeStateSchema,
    messages: z.array(forgeMessageWithPartsSchema),
    goalStats: sparkSessionGoalStatsSchema.optional(),
    todos: z.array(sparkSessionTodoItemSchema).optional(),
    todoGroups: z.array(sparkSessionTodoGroupSchema).optional(),
    slashCommands: z.array(sparkSlashCommandSchema).optional(),
  })
  .strict();
export type SparkSessionStateSnapshot = z.infer<typeof sparkSessionStateSnapshotSchema>;

export const forgeEventEnvelopeSchema = z
  .object({
    eventId: nonEmptyString,
    sessionId: nonEmptyString,
    turnId: nonEmptyString.optional(),
    seq: z.number().int().nonnegative(),
    traceId: nonEmptyString.optional(),
    timestamp: timestampMsSchema,
    deliveryKind: sparkDeliveryKindSchema.optional(),
  })
  .strict();

const sparkComputerUseOperationEventBaseSchema = z
  .object({
    eventId: nonEmptyString,
    sequenceNumber: z.number().int().nonnegative(),
    sessionId: nonEmptyString,
    timestamp: timestampMsSchema,
  })
  .strict();

const sparkComputerUseTurnStartedEventSchema = sparkComputerUseOperationEventBaseSchema.extend({
  kind: z.literal("turn-started"),
  turnId: nonEmptyString,
});
const sparkComputerUseTurnCompletedEventSchema = sparkComputerUseOperationEventBaseSchema.extend({
  kind: z.literal("turn-completed"),
  turnId: nonEmptyString,
});
const sparkComputerUseTurnFailedEventSchema = sparkComputerUseOperationEventBaseSchema.extend({
  kind: z.literal("turn-failed"),
  turnId: nonEmptyString,
});
const sparkComputerUseToolScheduledEventSchema = sparkComputerUseOperationEventBaseSchema.extend({
  kind: z.literal("tool-scheduled"),
  turnId: nonEmptyString,
  toolCallId: nonEmptyString,
  toolName: nonEmptyString,
  // Whether this cell is using Computer Use. It expresses only a boolean fact and no longer carries the action name; the old
  // operationAction obtained the action name by extracting it from model source, and any change to the SDK surface would break it entirely (see
  // usesComputerUse in bootstrap/src/forge-protocol/computer-use-operation-event.ts).
  // Attached only to scheduled: ToolCallStartedPayload has no input, and the model source is no longer available at start.
  computerUse: z.literal(true).optional(),
});
const sparkComputerUseToolStartedEventSchema = sparkComputerUseOperationEventBaseSchema.extend({
  kind: z.literal("tool-started"),
  turnId: nonEmptyString.optional(),
  toolCallId: nonEmptyString,
  toolName: nonEmptyString.optional(),
});
const sparkComputerUseSessionClosedEventSchema = sparkComputerUseOperationEventBaseSchema.extend({
  kind: z.literal("session-closed"),
});

export const sparkComputerUseOperationEventSchema = z.discriminatedUnion("kind", [
  sparkComputerUseTurnStartedEventSchema,
  sparkComputerUseTurnCompletedEventSchema,
  sparkComputerUseTurnFailedEventSchema,
  sparkComputerUseToolScheduledEventSchema,
  sparkComputerUseToolStartedEventSchema,
  sparkComputerUseSessionClosedEventSchema,
]);
export type SparkComputerUseOperationEvent = z.infer<typeof sparkComputerUseOperationEventSchema>;

export const sparkSessionEventTypeSchema = z.enum([
  "session.created",
  "session.resumed",
  "session.updated",
  "session.titleUpdated",
  "session.closed",
  "turn.started",
  "turn.steerQueued",
  "turn.steerDrained",
  "turn.completed",
  "turn.failed",
  "message.upserted",
  "message.removed",
  "part.started",
  "part.delta",
  "part.upserted",
  "part.removed",
  "model.streaming",
  "tool.updated",
  "permission.requested",
  "permission.resolved",
  "userInput.requested",
  "userInput.resolved",
  "checkpoint.created",
  "rewind.triggered",
  "streamRecovery.updated",
]);
export type SparkSessionEventType = z.infer<typeof sparkSessionEventTypeSchema>;

export const forgeProtocolErrorDetailSchema = z
  .object({
    type: nonEmptyString,
    message: nonEmptyString,
    stack: z.string().optional(),
    code: z.string().optional(),
    detail: z.string().optional(),
    underlyingErrorMessage: z.string().optional(),
    underlyingErrorDetail: z.string().optional(),
    attribution: errorAttributionSchema.optional(),
    retryable: z.boolean().optional(),
    data: z.unknown().optional(),
  })
  .strict();
export const sparkSessionCreatedEventPayloadSchema = z
  .object({
    mode: sparkSessionModeSchema,
    contextWindow: z.number().int().nonnegative(),
  })
  .strict();
export const sparkSessionResumedEventPayloadSchema = z
  .object({
    directory: nonEmptyString,
    interruptedToolCount: z.number().int().nonnegative(),
    messageCount: z.number().int().nonnegative(),
    partCount: z.number().int().nonnegative(),
    recoveredCompactTimelineCount: z.number().int().nonnegative().optional(),
    recoveredSteerInputCount: z.number().int().nonnegative().optional(),
    resumedTodoCount: z.number().int().nonnegative().optional(),
  })
  .strict();
export const sparkSessionTitleUpdatedEventPayloadSchema = z
  .object({
    messageID: nonEmptyString.optional(),
    previousTitle: z.string(),
    source: z.enum(["default", "first_input", "generated", "custom"]),
    title: z.string(),
  })
  .strict();
export const sparkTurnStartedEventPayloadSchema = z
  .object({
    // Bugfix (2026-11-17): a CLI between 8172e49580~148827e6dc sends the first attribution as is to the old turn.started,
    // and when undeclared, strict validation drops the whole event (Bot turn mixing, a ZodError when reading the running session summary). The current CLI has already
    // removed this field in the mapper; it is here only for compatibility with old senders, and the App does not use it (docs/forge-protocol.md "compatible turn start event").
    isFirstMessage: z.boolean().optional(),
    // The CLI's high-precision execution time may contain decimals; leaving it undeclared makes strict validation drop the whole start event, and the Bot then cannot clear the previous round's reply.
    executionStartedAt: z.number().nonnegative().optional(),
    // Bugfix: when the statistics source, workflow launch metadata and footnote index newly added to the CLI TurnStartedPayloadBase were left undeclared,
    // strict validation dropped the whole turn.started, the Bot did not receive task_run_started, and the previous round's body text leaked into the next round's delivery.
    workflowLaunch: workflowLaunchMetaSchema.optional(),
    epilogueStart: z.number().int().nonnegative().optional(),
    turnNumber: z.number().int().nonnegative(),
    input: z.string(),
    inputId: nonEmptyString.optional(),
    queryId: nonEmptyString.optional(),
    // Bugfix: the CLI writes the background execution attribution admitted by the Host into turn.started. When it is left undeclared here,
    // strict validation drops the whole start event, and a reused Bot private chat subscription cannot switch to the new turn.
    automationId: nonEmptyString.optional(),
    offPeakTaskId: nonEmptyString.optional(),
    offPeakRunType: z.enum(["init", "resume"]).optional(),
    inputSource: sparkTurnInputSourceSchema.optional(),
    // The CLI already carries the input source in the start event; leaving it undeclared makes strict validation reject the session event, so reading the running summary fails.
    inputOrigin: z.enum(["desktop", "mobile"]).optional(),
    inputVisibility: sparkMessageVisibilitySchema.optional(),
    executionKind: z.enum(["agent", "controlOnly"]).optional(),
    targetId: nonEmptyString.optional(),
    messageId: nonEmptyString.optional(),
    foregroundExecutionId: nonEmptyString.optional(),
    intent: jsonObjectSchema.optional(),
    originMeta: jsonObjectSchema.optional(),
    // The runtime passes through the background wake source, and the strict schema must declare it in sync to avoid dropping the whole event.
    backgroundSource: z.enum(["bash", "subagent"]).optional(),
    attachments: z.array(jsonObjectSchema).optional(),
  })
  .strict();
const sparkTurnSteerSourceSchema = z.enum(["plan_approval_feedback", "workflow_refine_feedback"]);
const sparkTurnSteerCommandKindSchema = z.enum(["sendText", "sendGoalCommand", "compact"]);
const sparkTurnSteerDeliverySchema = z.enum(["queue", "guide"]);

export const sparkTurnSteerQueuedEventPayloadSchema = z
  .object({
    pendingInputId: nonEmptyString,
    inputId: nonEmptyString.optional(),
    queryId: nonEmptyString.optional(),
    input: z.string(),
    inputPreview: z.string(),
    inputSize: z.number().int().nonnegative(),
    commandKind: sparkTurnSteerCommandKindSchema.optional(),
    source: sparkTurnSteerSourceSchema.optional(),
    // Bugfix: leaving fields of the CLI TurnSteerQueuedPayload undeclared makes strict validation drop the whole queued event.
    // The values of inputPresentation are defined by the CLI contracts and not read by v3 consumers; the enum is not copied here,
    // to avoid dropping the whole event again when the CLI adds a value.
    inputPresentation: nonEmptyString.optional(),
    automationId: nonEmptyString.optional(),
    toolDisallowlist: z.array(nonEmptyString).optional(),
    delivery: sparkTurnSteerDeliverySchema.optional(),
    targetTurnId: nonEmptyString,
    queueLength: z.number().int().nonnegative(),
    intent: jsonObjectSchema.optional(),
  })
  .strict();
export const sparkTurnSteerDrainedEventPayloadSchema = z
  .object({
    pendingInputIds: z.array(nonEmptyString),
    queryIds: z.array(nonEmptyString).optional(),
    targetTurnId: nonEmptyString,
    injectedMessageIds: z.array(nonEmptyString),
    drainedInputs: z
      .array(
        z
          .object({
            pendingInputId: nonEmptyString,
            messageId: nonEmptyString,
            text: z.string(),
            delivery: sparkTurnSteerDeliverySchema.optional(),
            intent: jsonObjectSchema.optional(),
            toolDisallowlist: z.array(nonEmptyString).optional(),
          })
          .strict(),
      )
      .optional(),
  })
  .strict();
export const forgeTurnCompletedEventPayloadSchema = z
  .object({
    response: z.string(),
    tokenCount: z.number().int().nonnegative(),
    usage: z.unknown().optional(),
    toolCallCount: z.number().int().nonnegative(),
    historyRoundCount: z.number().int().nonnegative().optional(),
    duration: z.number().nonnegative(),
    // The runtime turn.completed carries cacheStats, and the protocol schema previously missed this field.
    // A strict validation failure makes the desktop drop the terminal event, appearing as the message being complete but the UI never showing a reply.
    cacheStats: z
      .object({
        totalMessages: z.number().int().nonnegative(),
        cachedMessages: z.number().int().nonnegative(),
        lastCacheHit: z.boolean(),
        cacheReadTokens: z.number().int().nonnegative().optional(),
      })
      .strict()
      .optional(),
    inputId: nonEmptyString.optional(),
    resultType: z.enum([
      "success",
      // "cancelled": a user-initiated interrupt is a normal end, reported by reusing turn.completed, to avoid being mapped to turn.failed.
      "cancelled",
      "error_max_turns",
      "error_max_budget",
      "error_during_execution",
      "error_max_tool_calls",
    ]),
    backgroundSubagentResultConsumed: z.boolean().optional(),
  })
  .strict();
export const sparkTurnFailedEventPayloadSchema = z
  .object({
    error: forgeProtocolErrorDetailSchema,
    turnPhase: z.string(),
    inputId: nonEmptyString.optional(),
    backgroundSubagentResultConsumed: z.boolean().optional(),
  })
  .strict();
export const sparkMessageUpsertedEventPayloadSchema = z
  .object({
    content: z.string(),
    attachments: z.array(z.unknown()).optional(),
    toolCalls: z.array(z.unknown()).optional(),
    type: z.string().optional(),
    compactBoundary: z.unknown().optional(),
  })
  .strict();
export const sparkMessageRemovedEventPayloadSchema = z
  .object({
    messageId: nonEmptyString,
    reason: z.string().optional(),
  })
  .strict();
export const sparkMessagePartDeltaEventPayloadSchema = z
  .object({
    messageId: nonEmptyString,
    partId: nonEmptyString,
    field: z.enum(["text", "reasoning", "input", "output"]).optional(),
    delta: z.string(),
  })
  .strict();
export const sparkMessagePartUpsertedEventPayloadSchema = z
  .object({
    part: sparkMessagePartSchema,
  })
  .strict();
export const sparkMessagePartRemovedEventPayloadSchema = z
  .object({
    messageId: nonEmptyString,
    partId: nonEmptyString,
    reason: z.string().optional(),
  })
  .strict();
const sparkToolCallBasePayloadSchema = z
  .object({
    toolCallId: nonEmptyString,
    toolName: z.string().optional(),
    parentToolCallId: nonEmptyString.optional(),
    source: z.enum(["subagent"]).optional(),
    agentId: nonEmptyString.optional(),
    agentType: nonEmptyString.optional(),
    // A subagent mirror carries background attribution; a field missing from the strict schema makes the whole session/event dropped.
    background: z.boolean().optional(),
    childSessionId: nonEmptyString.optional(),
    childToolCallId: nonEmptyString.optional(),
    description: z.string().optional(),
  })
  .strict();

export const sparkToolUpdatedEventPayloadSchema = z.discriminatedUnion("kind", [
  sparkToolCallBasePayloadSchema
    .extend({
      kind: z.literal("scheduled"),
      // Fix: CLI scheduling events already carry the owning message ID; leaving it undeclared makes strict validation drop the whole event.
      assistantMessageId: nonEmptyString.optional(),
      toolName: nonEmptyString,
      input: z.unknown().optional(),
      inputByteLength: z.number().int().nonnegative().optional(),
      inputOmitted: z.boolean().optional(),
      inputRef: z.literal("model_stream").optional(),
      dependencies: z.array(nonEmptyString).optional(),
      parallelGroupIndex: z.number().int().nonnegative().optional(),
      canRunParallel: z.boolean().optional(),
      schedule: jsonObjectSchema.optional(),
    })
    .strict(),
  sparkToolCallBasePayloadSchema
    .extend({
      kind: z.literal("started"),
      startedAt: protocolInstantSchema,
    })
    .strict(),
  sparkToolCallBasePayloadSchema
    .extend({
      kind: z.literal("progress"),
      elapsedMs: z.number().nonnegative().optional(),
      pid: z.number().int().optional(),
      stdoutBytes: z.number().int().nonnegative().optional(),
      stderrBytes: z.number().int().nonnegative().optional(),
      outputBytes: z.number().int().nonnegative().optional(),
      outputPreview: executionOutputPreviewSchema.optional(),
      stdoutTail: z.string().optional(),
      stderrTail: z.string().optional(),
    })
    .strict(),
  sparkToolCallBasePayloadSchema
    .extend({
      kind: z.literal("result"),
      result: sparkToolResultObjectSchema,
      duration: z.number().nonnegative(),
    })
    .strict(),
  sparkToolCallBasePayloadSchema
    .extend({
      kind: z.literal("error"),
      error: forgeProtocolErrorDetailSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("batch"),
      toolCallIds: z.array(nonEmptyString),
      successCount: z.number().int().nonnegative(),
      errorCount: z.number().int().nonnegative(),
    })
    .strict(),
  sparkToolCallBasePayloadSchema
    .extend({
      kind: z.literal("raw"),
      payload: jsonObjectSchema,
    })
    .strict(),
]);
export const sparkPermissionRequestedEventPayloadSchema = z
  .object({
    requestId: nonEmptyString.optional(),
    toolCallId: nonEmptyString,
    toolName: nonEmptyString,
    riskLevel: z.enum(["low", "medium", "high", "critical"]),
    reason: z.string(),
    input: z.unknown(),
    suggestedPermissionUpdates: z.array(sparkPermissionUpdateSchema).optional(),
    approvalMode: z.literal("user-once").optional(),
    origin: sparkInteractionRequestOriginSchema.optional(),
    options: z.array(sparkPermissionOptionSchema).min(1),
    childSessionId: nonEmptyString.optional(),
    background: z.boolean().optional(),
  })
  .strict();
export const sparkPermissionResolvedEventPayloadSchema = z
  .object({
    requestId: nonEmptyString.optional(),
    toolCallId: nonEmptyString,
    toolName: nonEmptyString.optional(),
    decision: sparkPermissionDecisionSchema.optional(),
    reason: z.string().optional(),
    modifiedInput: z.unknown().optional(),
    inputSummary: z.unknown().optional(),
    childSessionId: nonEmptyString.optional(),
    background: z.boolean().optional(),
  })
  .strict();
export const sparkUserInputRequestedEventPayloadSchema = z
  .object({
    requestId: nonEmptyString,
    prompt: z.string(),
    inputType: z.enum(["text", "choice", "confirm"]).optional(),
    choices: z.array(z.string()).optional(),
  })
  .strict();
export const sparkUserInputResolvedEventPayloadSchema = z
  .object({
    requestId: nonEmptyString,
    value: z.unknown().optional(),
    cancelled: z.boolean().optional(),
  })
  .strict();
export const sparkSessionClosedEventPayloadSchema = z
  .object({
    reason: z.string().optional(),
  })
  .strict();

function sparkSessionEventEnvelopeFor<T extends SparkSessionEventType>(
  type: T,
  payload: z.ZodTypeAny,
) {
  return forgeEventEnvelopeSchema.extend({
    type: z.literal(type),
    payload: payload.optional(),
  });
}

export const sparkSessionEventSchema = z.discriminatedUnion("type", [
  sparkSessionEventEnvelopeFor("session.created", sparkSessionCreatedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("session.resumed", sparkSessionResumedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("session.updated", jsonObjectSchema),
  sparkSessionEventEnvelopeFor("session.titleUpdated", sparkSessionTitleUpdatedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("session.closed", sparkSessionClosedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("turn.started", sparkTurnStartedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("turn.steerQueued", sparkTurnSteerQueuedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("turn.steerDrained", sparkTurnSteerDrainedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("turn.completed", forgeTurnCompletedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("turn.failed", sparkTurnFailedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("message.upserted", sparkMessageUpsertedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("message.removed", sparkMessageRemovedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("part.started", sparkMessagePartUpsertedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("part.delta", sparkMessagePartDeltaEventPayloadSchema),
  sparkSessionEventEnvelopeFor("part.upserted", sparkMessagePartUpsertedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("part.removed", sparkMessagePartRemovedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("model.streaming", sparkModelStreamingEventPayloadSchema),
  sparkSessionEventEnvelopeFor("tool.updated", sparkToolUpdatedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("permission.requested", sparkPermissionRequestedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("permission.resolved", sparkPermissionResolvedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("userInput.requested", sparkUserInputRequestedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("userInput.resolved", sparkUserInputResolvedEventPayloadSchema),
  sparkSessionEventEnvelopeFor("checkpoint.created", jsonObjectSchema),
  sparkSessionEventEnvelopeFor("rewind.triggered", jsonObjectSchema),
  sparkSessionEventEnvelopeFor("streamRecovery.updated", jsonObjectSchema),
]);
export type SparkSessionEvent = z.infer<typeof sparkSessionEventSchema>;

export const sparkSessionEventsResultSchema = z
  .object({
    events: z.array(sparkSessionEventSchema),
  })
  .strict();
export const sparkSessionMessagesResultSchema = z
  .object({
    messages: z.array(forgeMessageWithPartsSchema),
  })
  .strict();
export const sparkStateUpdatedNotificationSchema = z
  .object({
    type: z.literal("state.updated"),
    scope: z.enum(["server", "workspace", "session"]),
    workspace: forgeWorkspaceRefSchema.optional(),
    sessionId: nonEmptyString.optional(),
    revision: z.number().int().nonnegative(),
    reason: z.string().optional(),
    patch: z.unknown(),
  })
  .strict();
export type SparkStateUpdatedNotification = z.infer<typeof sparkStateUpdatedNotificationSchema>;

export const sparkSessionSubscribeParamsSchema = z
  .object({
    sessionId: nonEmptyString,
    deliveryKind: sparkDeliveryKindSchema,
    afterSeq: z.number().int().nonnegative().optional(),
    includeSnapshot: z.boolean().default(false),
  })
  .strict();
export type SparkSessionSubscribeParams = z.infer<typeof sparkSessionSubscribeParamsSchema>;

export const sparkSessionSubscribeResultSchema = z
  .object({
    sessionId: nonEmptyString,
    eventSeq: z.number().int().nonnegative(),
    events: z.array(sparkSessionEventSchema),
    snapshot: sparkSessionStateSnapshotSchema.optional(),
  })
  .strict();
export const sparkSessionListResultSchema = z
  .object({
    sessions: z.array(sparkSessionInfoSchema),
  })
  .strict();

const sparkSessionSubagentBaseSchema = z
  .object({
    childSessionId: nonEmptyString,
    agentId: nonEmptyString.optional(),
    toolCallId: nonEmptyString.optional(),
    subagentType: nonEmptyString,
    title: nonEmptyString,
    summary: z.string().optional(),
    startedAt: z.number().int().nonnegative().optional(),
    endedAt: z.number().int().nonnegative().optional(),
  })
  .strict();

export const sparkSessionRunningSubagentSchema = sparkSessionSubagentBaseSchema.extend({
  status: z.enum(["running", "waiting", "blocked"]),
});
export type SparkSessionRunningSubagent = z.infer<typeof sparkSessionRunningSubagentSchema>;

export const sparkSessionEndedSubagentSchema = sparkSessionSubagentBaseSchema.extend({
  status: z.enum(["success", "failed", "cancelled", "lost"]),
});
export type SparkSessionEndedSubagent = z.infer<typeof sparkSessionEndedSubagentSchema>;

export const sparkSessionSubagentsResultSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    childSessionIds: z.array(nonEmptyString),
    running: z.array(sparkSessionRunningSubagentSchema),
    ended: z
      .object({
        total: z.number().int().nonnegative(),
        items: z.array(sparkSessionEndedSubagentSchema),
        nextCursor: nonEmptyString.optional(),
      })
      .strict(),
  })
  .strict();
export type SparkSessionSubagentsResult = z.infer<typeof sparkSessionSubagentsResultSchema>;
/** The zod form in the protocol of the value domain of the server feature key (packages/shared/src/dynamic-workflow-feature.ts). */
export const sparkDynamicWorkflowModeSchema = z.enum(DYNAMIC_WORKFLOW_MODES);

export const sparkSessionCreateParamsSchema = z
  .object({
    additionalDirectories: z.array(nonEmptyString).max(256).optional(),
    sessionId: nonEmptyString.optional(),
    workspace: forgeWorkspaceRefSchema,
    parentSessionId: nonEmptyString.optional(),
    mode: sparkSessionModeSchema.optional(),
    model: modelSelectionSchema.optional(),
    persistence: sparkSessionPersistenceSchema.optional(),
    thoughtLevel: nonEmptyString.optional(),
    titleGenerationEnabled: z.boolean().optional(),
    mcpServers: z.array(forgeProtocolMcpServerSchema).optional(),
    toolAllowlist: z.array(nonEmptyString).optional(),
    toolDenylist: z.array(nonEmptyString).optional(),
    importedHistory: sparkSessionImportHistorySchema.optional(),
    // The host decides whether to register the tool only by local service assembly/remote/client form, and does not read the gray rollout;
    // not sent when absent = not registered; gray rollout and plan admission are checked in the Host handler that actually creates it.
    offPeakToolEnabled: z.boolean().optional(),
    // Dynamic workflow gray rollout: the same as offPeakToolEnabled
    // pattern: sent down after the host decides, and not sent when absent = the workflow tool cluster is not registered (fail-closed).
    dynamicWorkflowEnabled: z.boolean().optional(),
    // The gray rollout mode is sent down in the same row as the boolean (launch.md "On demand: activation"): `onDemand` makes the CLI defer the ten
    // tools until the first `/workflow` in the session; absent = act per the boolean (alwaysOn), for pairing with an old Host.
    dynamicWorkflowMode: sparkDynamicWorkflowModeSchema.optional(),
  })
  .strict();
export type SparkSessionCreateParams = z.infer<typeof sparkSessionCreateParamsSchema>;

export const sparkSessionResumeParamsSchema = z
  .object({
    additionalDirectories: z.array(nonEmptyString).max(256).optional(),
    sessionId: nonEmptyString,
    workspace: forgeWorkspaceRefSchema.optional(),
    // When an old session has no runtime/model_selection entry yet, the index metadata of the same task provides the migration hint.
    thoughtLevel: nonEmptyString.optional(),
    mcpServers: z.array(forgeProtocolMcpServerSchema).optional(),
    // When cold recovery rebuilds the runtime it must keep create's tool surface constraints (otherwise allow/deny would be bypassed, especially for CUA sessions).
    toolAllowlist: z.array(nonEmptyString).optional(),
    toolDenylist: z.array(nonEmptyString).optional(),
    // The same semantics as create; resume omitting it would make cold recovery lose the Off-Peak tool surface.
    offPeakToolEnabled: z.boolean().optional(),
    // The same semantics as create; resume omitting it would make cold recovery lose the workflow tool cluster.
    dynamicWorkflowEnabled: z.boolean().optional(),
    dynamicWorkflowMode: sparkDynamicWorkflowModeSchema.optional(),
  })
  .strict();
export type SparkSessionResumeParams = z.infer<typeof sparkSessionResumeParamsSchema>;

export const sparkSessionListParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema.optional(),
    sessionIds: z.array(nonEmptyString).min(1).max(64).optional(),
    limit: z.number().int().positive().optional(),
  })
  .strict();
export type SparkSessionListParams = z.infer<typeof sparkSessionListParamsSchema>;

export const sparkSessionSubagentsParamsSchema = z
  .object({
    sessionId: nonEmptyString,
    endedCursor: nonEmptyString.optional(),
    endedLimit: z.number().int().positive().max(100).default(20),
  })
  .strict();
export type SparkSessionSubagentsParams = z.infer<typeof sparkSessionSubagentsParamsSchema>;

export const sparkUsageStatsParamsSchema = z
  .object({
    range: z.enum(APP_USAGE_RANGES),
    timeZone: z.string().optional(),
  })
  .strict();
export const sparkUsageStatsResultSchema = appUsageSnapshotSchema;
export const sparkTaskTokenUsageParamsSchema = z
  .object({
    sessionId: nonEmptyString,
  })
  .strict();
export const sparkTaskTokenUsageResultSchema = z
  .object({
    sessionId: nonEmptyString,
    totalTokens: z.number().int().nonnegative(),
    inputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    reasoningTokens: z.number().int().nonnegative(),
    cacheCreationTokens: z.number().int().nonnegative(),
    cacheReadTokens: z.number().int().nonnegative(),
    modelRequestCount: z.number().int().nonnegative(),
    modelErrorCount: z.number().int().nonnegative(),
    inputBaselineBySource: z.record(z.string(), z.number().int().nonnegative()),
  })
  .strict();
export type SparkTaskTokenUsageResult = z.infer<typeof sparkTaskTokenUsageResultSchema>;

export const sparkSessionReadParamsSchema = z
  .object({
    sessionId: nonEmptyString,
    deliveryKind: sparkDeliveryKindSchema.optional(),
    messageLimit: z.number().int().positive().optional(),
    afterSeq: z.number().int().nonnegative().optional(),
    // "index": used only by task index resync, returning a snapshot of the same structure with tool/reasoning/data URL large payloads stripped,
    // and the result must not be written back to UI state; when absent it equals "full".
    contentProfile: z.enum(["full", "index"]).optional(),
  })
  .strict();
export type SparkSessionReadParams = z.infer<typeof sparkSessionReadParamsSchema>;

export const sparkSessionMessagesParamsSchema = z
  .object({
    sessionId: nonEmptyString,
    afterMessageId: nonEmptyString.optional(),
    limit: z.number().int().positive().optional(),
    // By default the most recent history window is kept; forward paginates starting from the earliest message after the cursor.
    direction: z.enum(["forward", "backward"]).optional(),
  })
  .strict();
export type SparkSessionMessagesParams = z.infer<typeof sparkSessionMessagesParamsSchema>;

export const sparkSessionEventsParamsSchema = z
  .object({
    sessionId: nonEmptyString,
    afterSeq: z.number().int().nonnegative().optional(),
    limit: z.number().int().positive().optional(),
  })
  .strict();
export type SparkSessionEventsParams = z.infer<typeof sparkSessionEventsParamsSchema>;

export const sparkSessionRuntimePreferencesScopeSchema = z.enum([
  "runtime-materialization",
  "user-execution",
]);
export type SparkSessionRuntimePreferencesScope = z.infer<
  typeof sparkSessionRuntimePreferencesScopeSchema
>;

// subagents/readRuntimeConfig returns the complete snapshot already resolved by the Host or an explicit built-in fallback, and no longer passes Markdown.
export {
  subagentRuntimeConfigSchema,
  type SubagentRuntimeConfig,
} from "../subagent-runtime-config.js";
export const sparkSubagentsReadRuntimeConfigParamsSchema = z
  .object({ sessionId: nonEmptyString, workspace: forgeWorkspaceRefSchema.optional() })
  .strict();

// session/readReplyLanguage: the CLI reads the Agent reply language setting when collecting input attachments (docs/i18n/agent-reply-language.md).
// The Host answers synchronously from memory; a Host that has no setting or does not support it (remote, Web) answers null. The value is Host-level, with no workspace.
export const SPARK_REPLY_LANGUAGE_REQUEST_TIMEOUT_MS = 2_000;
export const sparkSessionReadReplyLanguageParamsSchema = z
  .object({ sessionId: nonEmptyString })
  .strict();
export const sparkSessionReadReplyLanguageResultSchema = z
  .object({ language: replyLanguageSchema.nullable() })
  .strict();

export const SPARK_SESSION_RUNTIME_PREFERENCES_REQUEST_TIMEOUT_MS = 15_000;

export const sparkSessionRequestRuntimePreferencesParamsSchema = z
  .object({
    sessionId: nonEmptyString,
    scope: sparkSessionRuntimePreferencesScopeSchema,
    workspace: forgeWorkspaceRefSchema.optional(),
    // The CLI gives the directory source from the persisted parent chain; the target sessionId still keeps the child identity.
    directorySessionId: nonEmptyString.optional(),
  })
  .strict();
export type SparkSessionRequestRuntimePreferencesParams = z.infer<
  typeof sparkSessionRequestRuntimePreferencesParamsSchema
>;

export const DEFAULT_SPARK_MODEL_CONTEXT_BUDGET_STRATEGY = "preflight-v1" as const;

// 3.12.2: legacy is only for receiving compatibility with the old protocol; the Runtime always normalizes to the shared default policy above.
export const sparkModelContextBudgetStrategySchema = z.enum(["legacy", "preflight-v1"]);
export type SparkModelContextBudgetStrategy = z.infer<typeof sparkModelContextBudgetStrategySchema>;

export const sparkSessionRuntimePreferencesResultSchema = z
  .object({
    additionalDirectories: z.array(nonEmptyString).max(256).optional(),
    nativeSearchEnhancementsEnabled: z.boolean(),
    toolSearchMode: appToolSearchModeSchema.default("off"),
    // An old Host's absence means off; the CLI reads it only when creating or cold-recovering the runtime.
    totalTokensReminderEnabled: z.boolean().default(false),
    // Whether the Agent always runs in the background; an old Host's absence means on by the product default. The CLI reads it only when creating or cold-recovering the runtime.
    agentAlwaysBackgroundEnabled: z.boolean().default(true),
    subagentRuntimeConfigEnabled: z.boolean().optional(),
    // An old Host's absence means App control tools are not registered; declared only by the Host's capability assembly.
    appControlEnabled: z.boolean().optional(),
    memoryEnabled: z.boolean().default(false),
    askUserQuestionAutoResolutionEnabled: z.boolean().default(false),
    // Idea 2: watch the workspace for AI! / AI? editor comments. An old Host's absence means off (the safe default).
    aiCommentWatchEnabled: z.boolean().default(false),
    integratedTerminalShell: integratedTerminalShellSelectionSchema.optional(),
    // Compatible with old Hosts: when the field is missing, the current default policy is used at the protocol parsing boundary.
    modelContextBudgetStrategy: sparkModelContextBudgetStrategySchema.default(
      DEFAULT_SPARK_MODEL_CONTEXT_BUDGET_STRATEGY,
    ),
  })
  .strict();
export type SparkSessionRuntimePreferencesResult = z.infer<
  typeof sparkSessionRuntimePreferencesResultSchema
>;

/**
 * The IAB visible state the App collects read-only before submitting a prompt. This field is used only for provider-visible
 * ambient context and does not enter the user-visible transcript; the content is bounded, and carrying page body text or credentials is forbidden.
 */
export const sparkBrowserAmbientContextSchema = z
  .object({
    tabCount: z.number().int().positive().max(100),
    currentUrl: z.string().trim().min(1).max(4096).optional(),
  })
  .strict();
export type SparkBrowserAmbientContext = z.infer<typeof sparkBrowserAmbientContextSchema>;

export const sparkSessionSendParamsSchema = z
  .object({
    sessionId: nonEmptyString,
    modelSelection: modelSelectionSchema.optional(),
    modelSelectionBasis: modelSelectionSchema.optional(),
    modelExecution: modelExecutionSchema.optional(),
    inputId: nonEmptyString.optional(),
    queryId: nonEmptyString.optional(),
    content: z.string(),
    attachments: z.array(jsonObjectSchema).optional(),
    browserAmbientContext: sparkBrowserAmbientContextSchema.optional(),
    expectedRevision: z.number().int().nonnegative().optional(),
    expectedProviderRevision: nonEmptyString.optional(),
    automationId: nonEmptyString.optional(),
    offPeakTaskId: nonEmptyString.optional(),
    offPeakRunType: z.enum(["init", "resume"]).optional(),
    botDeliveryTarget: sparkAutomationBotDeliveryTargetSchema.optional(),
    toolDenylist: z.array(nonEmptyString).optional(),
  })
  .strict()
  .superRefine((payload, context) => {
    if (payload.automationId && payload.offPeakTaskId) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "automationId and offPeakTaskId are mutually exclusive",
      });
    }
    if (payload.offPeakRunType && !payload.offPeakTaskId) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "offPeakRunType requires offPeakTaskId",
        path: ["offPeakRunType"],
      });
    }
    if (payload.modelExecution && !payload.modelSelection) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "modelExecution requires modelSelection",
        path: ["modelExecution"],
      });
    }
  });
export const sparkSessionSendResultSchema = z
  .object({
    sessionId: nonEmptyString,
    accepted: z.literal(true),
    stateRevision: z.number().int().nonnegative(),
  })
  .strict();
export type SparkSessionSendResult = z.infer<typeof sparkSessionSendResultSchema>;

export const sparkSessionHistoryTargetSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("turn"),
      turnIndex: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("message"),
      messageId: nonEmptyString,
    })
    .strict(),
  z
    .object({
      kind: z.literal("checkpoint"),
      checkpointId: nonEmptyString,
    })
    .strict(),
  z
    .object({
      kind: z.literal("latestCheckpoint"),
    })
    .strict(),
]);
export type SparkSessionHistoryTarget = z.infer<typeof sparkSessionHistoryTargetSchema>;

export const sparkSessionForkParamsSchema = z
  .object({
    sessionId: nonEmptyString,
    target: sparkSessionHistoryTargetSchema.default({
      kind: "latestCheckpoint",
    }),
    expectedRevision: z.number().int().nonnegative().optional(),
  })
  .strict();
export type SparkSessionForkParams = z.infer<typeof sparkSessionForkParamsSchema>;

export const sparkSessionForkResultSchema = z
  .object({
    forkedSessionId: nonEmptyString,
    parentSessionId: nonEmptyString.optional(),
    targetMessageId: nonEmptyString.optional(),
    targetCheckpointId: nonEmptyString.optional(),
    response: z.string(),
    snapshot: sparkSessionStateSnapshotSchema,
  })
  .strict();
export type SparkSessionForkResult = z.infer<typeof sparkSessionForkResultSchema>;

export const sparkSessionCompactParamsSchema = z
  .object({
    sessionId: nonEmptyString,
    inputId: nonEmptyString.optional(),
    instructions: z.string().optional(),
    expectedRevision: z.number().int().nonnegative().optional(),
  })
  .strict();
export type SparkSessionCompactParams = z.infer<typeof sparkSessionCompactParamsSchema>;

export const sparkSessionCompactResultSchema = z
  .object({
    response: z.string(),
    snapshot: sparkSessionStateSnapshotSchema,
    compact: z
      .object({
        state: z.enum(["accepted", "already_running"]),
        inputId: nonEmptyString.optional(),
        operationId: nonEmptyString.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type SparkSessionCompactResult = z.infer<typeof sparkSessionCompactResultSchema>;

export const sparkSessionGoalActionSchema = z.enum([
  "show",
  "set",
  "replace",
  "pause",
  "resume",
  "clear",
]);
export type SparkSessionGoalAction = z.infer<typeof sparkSessionGoalActionSchema>;

export const sparkSessionGoalParamsSchema = z
  .object({
    sessionId: nonEmptyString,
    inputId: nonEmptyString.optional(),
    action: sparkSessionGoalActionSchema,
    objective: z.string().optional(),
    expectedRevision: z.number().int().nonnegative().optional(),
  })
  .strict();
export type SparkSessionGoalParams = z.infer<typeof sparkSessionGoalParamsSchema>;

export const sparkSessionGoalResultSchema = z
  .object({
    response: z.string(),
    snapshot: sparkSessionStateSnapshotSchema,
    startedTurn: z.boolean().optional(),
  })
  .strict();
export type SparkSessionGoalResult = z.infer<typeof sparkSessionGoalResultSchema>;

export const sparkSessionStopParamsSchema = z
  .object({
    sessionId: nonEmptyString,
  })
  .strict();
const sparkBackgroundTaskInfoStatusSchema = z.enum([
  "running",
  "completed",
  "failed",
  "timed_out",
  "cancelled",
  "spawn_error",
  "lost",
]);

export const sparkBackgroundTaskInfoSchema = z
  .object({
    taskId: nonEmptyString,
    toolCallId: nonEmptyString.optional(),
    toolName: nonEmptyString.optional(),
    taskKind: z.enum(["bash", "subagent"]).optional(),
    blocked: z.boolean().optional(),
    blockedReason: z.string().optional(),
    cancellable: z.boolean().optional(),
    cancelRequestedAt: protocolInstantSchema.optional(),
    command: z.string().optional(),
    description: z.string().optional(),
    status: sparkBackgroundTaskInfoStatusSchema,
    pid: z.number().int().positive().optional(),
    startedAt: protocolInstantSchema.optional(),
    completedAt: protocolInstantSchema.optional(),
    outputPath: z.string().optional(),
    stderrPersistedOutputPath: z.string().optional(),
    stdoutPersistedOutputPath: z.string().optional(),
    outputBytes: z.number().int().nonnegative().optional(),
    outputTruncated: z.boolean().optional(),
    outputTail: z.string().optional(),
    stderrBytes: z.number().int().nonnegative().optional(),
    stderrTail: z.string().optional(),
    stdoutBytes: z.number().int().nonnegative().optional(),
    stdoutTail: z.string().optional(),
    terminalId: nonEmptyString.optional(),
  })
  .strict();
export const sparkSessionCancelBackgroundTaskParamsSchema = z
  .object({
    sessionId: nonEmptyString,
    taskId: nonEmptyString,
  })
  .strict();
export type SparkSessionCancelBackgroundTaskParams = z.infer<
  typeof sparkSessionCancelBackgroundTaskParamsSchema
>;

export const sparkSessionCancelBackgroundTaskResultSchema = z
  .object({
    cancelled: z.boolean(),
    reason: z.string().optional(),
    snapshot: sparkBackgroundTaskInfoSchema.optional(),
    status: sparkBackgroundTaskInfoStatusSchema,
    taskId: nonEmptyString,
  })
  .strict();
export type SparkSessionCancelBackgroundTaskResult = z.infer<
  typeof sparkSessionCancelBackgroundTaskResultSchema
>;

export const sparkSessionSetModelParamsSchema = z
  .object({
    sessionId: nonEmptyString,
    model: modelSelectionSchema,
    expectedRevision: z.number().int().nonnegative().optional(),
    persistAsWorkspaceLastUsed: z.boolean().default(true),
  })
  .strict();
export type SparkSessionSetModelParams = z.infer<typeof sparkSessionSetModelParamsSchema>;

export const sparkSessionSetThoughtLevelParamsSchema = z
  .object({
    sessionId: nonEmptyString,
    thoughtLevel: nonEmptyString.optional(),
    expectedRevision: z.number().int().nonnegative().optional(),
    persistAsWorkspaceLastUsed: z.boolean().default(true),
  })
  .strict();
export type SparkSessionSetThoughtLevelParams = z.infer<
  typeof sparkSessionSetThoughtLevelParamsSchema
>;

export const sparkSessionSetModeParamsSchema = z
  .object({
    sessionId: nonEmptyString,
    mode: sparkSessionModeSchema,
    expectedRevision: z.number().int().nonnegative().optional(),
  })
  .strict();
export type SparkSessionSetModeParams = z.infer<typeof sparkSessionSetModeParamsSchema>;

export const sparkSessionCloseParamsSchema = z
  .object({
    sessionId: nonEmptyString,
    expectedPersistence: sparkSessionPersistenceSchema.optional(),
  })
  .strict();
export type SparkSessionCloseParams = z.infer<typeof sparkSessionCloseParamsSchema>;
export const sparkSessionCloseResultSchema = z
  .object({
    closed: z.boolean().optional(),
  })
  .strict();
export type SparkSessionCloseResult = z.infer<typeof sparkSessionCloseResultSchema>;
/**
 * Unloads all resident sessions whose cwd is inside directory; if any session is busy, none are unloaded (docs/git/worktree.md section 8.3).
 * Provided with the worktreeCwd capability.
 */
export const sparkSessionReleaseUnderDirectoryParamsSchema = z
  .object({ directory: nonEmptyString })
  .strict();
export type SparkSessionReleaseUnderDirectoryParams = z.infer<
  typeof sparkSessionReleaseUnderDirectoryParamsSchema
>;
export const sparkSessionReleaseUnderDirectoryResultSchema = z
  .object({ released: z.array(nonEmptyString), busy: z.array(nonEmptyString) })
  .strict();
export type SparkSessionReleaseUnderDirectoryResult = z.infer<
  typeof sparkSessionReleaseUnderDirectoryResultSchema
>;
export const sparkWorkspaceReadPresentationParamsSchema = z
  .object({ workspace: forgeWorkspaceRefSchema })
  .strict();
export const sparkWorkspacePresentationSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    mode: sparkSessionModeSchema,
    slashCommands: z.array(sparkSlashCommandSchema),
  })
  .strict();
export type SparkWorkspacePresentation = z.infer<typeof sparkWorkspacePresentationSchema>;
const workspaceHookSha256DigestSchema = z.string().regex(/^[a-f0-9]{64}$/u);
export const sparkWorkspaceHookTrustGrantParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    bundleDigest: workspaceHookSha256DigestSchema,
    hookDeclarationDigest: workspaceHookSha256DigestSchema,
  })
  .strict();
export type SparkWorkspaceHookTrustGrantParams = z.infer<
  typeof sparkWorkspaceHookTrustGrantParamsSchema
>;
export const sparkWorkspaceHookTrustGrantReasonCodeSchema = z.enum([
  "workspace_hooks_blocked_by_policy",
  "workspace_hooks_bundle_changed",
  "workspace_hooks_snapshot_mismatch",
  "workspace_hooks_policy_requires_pretrust",
  "workspace_hooks_trust_store_corrupt",
  "workspace_hooks_config_unreadable",
  // The entry script does not exist or cannot be read, so there is no reviewable content (docs/specs/workspace-hook-trust.md D24).
  "workspace_hook_script_unavailable",
]);
export type SparkWorkspaceHookTrustGrantReasonCode = z.infer<
  typeof sparkWorkspaceHookTrustGrantReasonCodeSchema
>;
export const sparkWorkspaceHookTrustGrantResultSchema = z
  .object({
    accepted: z.boolean(),
    reasonCode: sparkWorkspaceHookTrustGrantReasonCodeSchema.optional(),
  })
  .strict();
export type SparkWorkspaceHookTrustGrantResult = z.infer<
  typeof sparkWorkspaceHookTrustGrantResultSchema
>;
const sparkWorkspaceModelToolCallSchema = z
  .object({
    id: nonEmptyString,
    name: nonEmptyString,
    input: z.unknown(),
  })
  .strict();
const sparkWorkspaceModelMessageSchema = z.discriminatedUnion("role", [
  z.object({ role: z.literal("system"), content: z.string() }).strict(),
  z.object({ role: z.literal("user"), content: z.string() }).strict(),
  z
    .object({
      role: z.literal("assistant"),
      content: z.string(),
      toolCalls: z.array(sparkWorkspaceModelToolCallSchema).optional(),
    })
    .strict(),
  z
    .object({
      role: z.literal("tool"),
      content: z.string(),
      toolCallId: nonEmptyString,
      toolName: nonEmptyString,
      isError: z.boolean().optional(),
    })
    .strict(),
]);
const sparkWorkspaceModelToolSchema = z
  .object({
    name: nonEmptyString,
    description: z.string().optional(),
    inputSchema: z.record(z.string(), z.unknown()),
  })
  .strict();

export const sparkWorkspaceGenerateTextParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    selection: modelSelectionSchema,
    prompt: nonEmptyString.optional(),
    messages: z.array(sparkWorkspaceModelMessageSchema).min(1).optional(),
    tools: z.array(sparkWorkspaceModelToolSchema).optional(),
    querySource: nonEmptyString,
    maxOutputTokens: z.number().int().positive().optional(),
    operationId: nonEmptyString.optional(),
  })
  .strict()
  .refine((value) => value.prompt !== undefined || value.messages !== undefined, {
    message: "At least one of prompt or messages is required",
  });
export const sparkWorkspaceGenerateTextResultSchema = z
  .object({
    text: z.string(),
    selection: modelSelectionSchema,
    toolCalls: z.array(sparkWorkspaceModelToolCallSchema).optional(),
    // Optional to stay compatible with old app-servers still running; the new CLI always returns a structured end reason.
    finishReason: z.string().optional(),
    usage: z
      .object({
        inputTokens: z.number().nonnegative().optional(),
        outputTokens: z.number().nonnegative().optional(),
        totalTokens: z.number().nonnegative().optional(),
        cacheReadTokens: z.number().nonnegative().optional(),
        cacheWriteTokens: z.number().nonnegative().optional(),
        reasoningTokens: z.number().nonnegative().optional(),
        serverToolUse: z
          .object({
            webSearchRequests: z.number().nonnegative().optional(),
            webFetchRequests: z.number().nonnegative().optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type SparkWorkspaceGenerateTextParams = z.infer<
  typeof sparkWorkspaceGenerateTextParamsSchema
>;
export type SparkWorkspaceModelMessage = z.infer<typeof sparkWorkspaceModelMessageSchema>;
export type SparkWorkspaceModelTool = z.infer<typeof sparkWorkspaceModelToolSchema>;
export type SparkWorkspaceGenerateTextResult = z.infer<
  typeof sparkWorkspaceGenerateTextResultSchema
>;
export const sparkWorkspaceCancelGenerateTextParamsSchema = z
  .object({ operationId: nonEmptyString })
  .strict();
export const sparkWorkspaceCancelGenerateTextResultSchema = z
  .object({ operationId: nonEmptyString, cancelled: z.boolean() })
  .strict();

export const sparkProviderTestModelConnectivityParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    selection: modelSelectionSchema,
  })
  .strict();
export const sparkProviderTestModelConnectivityResultSchema = z
  .object({ success: z.literal(true) })
  .strict();
export type SparkProviderTestModelConnectivityParams = z.infer<
  typeof sparkProviderTestModelConnectivityParamsSchema
>;
export type SparkProviderTestModelConnectivityResult = z.infer<
  typeof sparkProviderTestModelConnectivityResultSchema
>;

export const sparkProviderUpdateAccountConfigParamsSchema = z
  .object({
    revision: nonEmptyString,
    basedOnSparkBuiltinRevision: nonEmptyString,
    // Field validation of Provider Config is handled by @spark/provider; the protocol layer constrains only the transportable envelope.
    providers: z.record(z.string(), z.unknown()),
    // The account state and the Overlay must be passed together, otherwise the Worker would lose the execution gate of a non-current plan.
    states: z.record(
      z.string(),
      z
        .object({
          availability: z.enum(["available", "pending", "unavailable", "unknown"]),
          entitled: z.boolean(),
          unavailableReason: accountProviderUnavailableReasonSchema.optional(),
          current: z.boolean().optional(),
          connectionKey: z.string().optional(),
          effectiveAt: z.number().finite().optional(),
        })
        .strict(),
    ),
  })
  .strict();
export const sparkProviderUpdateAccountConfigResultSchema = z
  .object({
    // Receiving the account result does not mean the matching Built-in has arrived; the app version can only read the Registry snapshot.
    receivedRevision: nonEmptyString,
    providerCount: z.number().int().nonnegative(),
    status: z.enum(["received", "unchanged"]),
  })
  .strict();
export type SparkProviderUpdateAccountConfigResult = z.infer<
  typeof sparkProviderUpdateAccountConfigResultSchema
>;
/** The Worker rebuilds the in-process Provider Registry from the official Config Store of its Environment. */
export const sparkProviderRefreshRegistryParamsSchema = z
  .object({
    reason: nonEmptyString,
  })
  .strict();
export const sparkProviderRefreshRegistryResultSchema = z
  .object({
    refreshed: z.literal(true),
  })
  .strict();
export type SparkProviderRefreshRegistryParams = z.infer<
  typeof sparkProviderRefreshRegistryParamsSchema
>;
export type SparkProviderRefreshRegistryResult = z.infer<
  typeof sparkProviderRefreshRegistryResultSchema
>;
export const sparkInteractionPreferencesSchema = z
  .object({
    askUserQuestionAutoResolutionEnabled: z.boolean(),
  })
  .strict();
export type SparkInteractionPreferences = z.infer<typeof sparkInteractionPreferencesSchema>;

export const sparkWorkspaceUpdateInteractionPreferencesParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    preferences: sparkInteractionPreferencesSchema,
  })
  .strict();
export type SparkWorkspaceUpdateInteractionPreferencesParams = z.infer<
  typeof sparkWorkspaceUpdateInteractionPreferencesParamsSchema
>;

export const sparkWorkspaceUpdateInteractionPreferencesResultSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    askUserQuestionAutoResolutionEnabled: z.boolean(),
    snoozedInteractionCount: z.number().int().nonnegative(),
  })
  .strict();
export type SparkWorkspaceUpdateInteractionPreferencesResult = z.infer<
  typeof sparkWorkspaceUpdateInteractionPreferencesResultSchema
>;

export const sparkModelIoPreferencesSchema = z
  .object({
    fullRetentionEnabled: z.boolean(),
    recordingEnabled: z.boolean().default(false),
    gitContextEnabled: z.boolean().default(true),
  })
  .strict();
export type SparkModelIoPreferences = z.infer<typeof sparkModelIoPreferencesSchema>;

export const sparkWorkspaceUpdateModelIoPreferencesParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    preferences: sparkModelIoPreferencesSchema,
  })
  .strict();
export type SparkWorkspaceUpdateModelIoPreferencesParams = z.infer<
  typeof sparkWorkspaceUpdateModelIoPreferencesParamsSchema
>;

export const sparkWorkspaceUpdateModelIoPreferencesResultSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    fullRetentionEnabled: z.boolean(),
    recordingEnabled: z.boolean().default(false),
    gitContextEnabled: z.boolean().default(true),
    updatedSessionCount: z.number().int().nonnegative(),
  })
  .strict();
export type SparkWorkspaceUpdateModelIoPreferencesResult = z.infer<
  typeof sparkWorkspaceUpdateModelIoPreferencesResultSchema
>;

export const sparkWorkspaceUpdateOffPeakToolPolicyParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    enabled: z.boolean(),
  })
  .strict();
export type SparkWorkspaceUpdateOffPeakToolPolicyParams = z.infer<
  typeof sparkWorkspaceUpdateOffPeakToolPolicyParamsSchema
>;

export const sparkWorkspaceUpdateOffPeakToolPolicyResultSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    enabled: z.boolean(),
  })
  .strict();
export type SparkWorkspaceUpdateOffPeakToolPolicyResult = z.infer<
  typeof sparkWorkspaceUpdateOffPeakToolPolicyResultSchema
>;

// Dynamic workflow gray rollout gate: a workspace-level fact,
// using the same host -> CLI sync pattern as Off-Peak; an old CLI's method-not-found -> the host degrades and ignores it.
export const sparkWorkspaceUpdateDynamicWorkflowPolicyParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    enabled: z.boolean(),
    // launch.md "On demand: activation": mode is in the same row as the boolean; when absent the CLI acts per the boolean (alwaysOn).
    mode: sparkDynamicWorkflowModeSchema.optional(),
  })
  .strict();
export type SparkWorkspaceUpdateDynamicWorkflowPolicyParams = z.infer<
  typeof sparkWorkspaceUpdateDynamicWorkflowPolicyParamsSchema
>;

export const sparkWorkspaceUpdateDynamicWorkflowPolicyResultSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    enabled: z.boolean(),
  })
  .strict();
export type SparkWorkspaceUpdateDynamicWorkflowPolicyResult = z.infer<
  typeof sparkWorkspaceUpdateDynamicWorkflowPolicyResultSchema
>;

export const sparkPermissionRequestParamsSchema = z
  .object({
    requestId: nonEmptyString,
    sessionId: nonEmptyString,
    turnId: nonEmptyString.optional(),
    toolCallId: nonEmptyString,
    toolName: nonEmptyString,
    reason: z.string(),
    riskLevel: z.enum(["low", "medium", "high", "critical"]),
    input: z.unknown(),
    origin: sparkInteractionRequestOriginSchema.optional(),
    options: z.array(sparkPermissionOptionSchema).min(1),
  })
  .strict();
export type SparkPermissionRequestParams = z.infer<typeof sparkPermissionRequestParamsSchema>;

/** The Agent asks the app to enumerate the browser backends reachable and handshaken for the current workspace/session. */
export const sparkBrowserListParamsSchema = z
  .object({
    requestId: nonEmptyString,
    sessionId: nonEmptyString,
    turnId: nonEmptyString.optional(),
    workspaceKey: nonEmptyString,
    workspacePath: nonEmptyString,
    workspaceIdentity: nonEmptyString.optional(),
    remoteSessionId: nonEmptyString.optional(),
    clientMode: browserClientModeSchema,
    sessionContext: browserSessionContextKindSchema,
  })
  .strict();
export type SparkBrowserListParams = z.infer<typeof sparkBrowserListParamsSchema>;

export const sparkBrowserListResultSchema = browserBackendListResultSchema;
export type SparkBrowserListResult = z.infer<typeof sparkBrowserListResultSchema>;

/** The Agent sends a browser-use command to the app for execution. */
export const sparkBrowserExecuteParamsSchema = z
  .object({
    controlScopeId: nonEmptyString.optional(),
    requestId: nonEmptyString,
    sessionId: nonEmptyString,
    turnId: nonEmptyString.optional(),
    browserId: nonEmptyString.optional(),
    browserGeneration: z.number().int().nonnegative().optional(),
    workspaceKey: nonEmptyString.optional(),
    workspacePath: nonEmptyString.optional(),
    workspaceIdentity: nonEmptyString.optional(),
    remoteSessionId: nonEmptyString.optional(),
    clientMode: browserClientModeSchema.optional(),
    sessionContext: browserSessionContextKindSchema.optional(),
    command: browserCommandSchema,
  })
  .strict();
export type SparkBrowserExecuteParams = z.infer<typeof sparkBrowserExecuteParamsSchema>;

// The browser command result is a same-source protocol result for the app/agent; its duplicate_request_id is used to reject correlation key conflicts at the boundary that actually maintains
// the pending/running lifecycle, and it must not rely on upstream UUID probability for the guarantee.
export const sparkBrowserExecuteResultSchema = browserCommandResultSchema;
export type SparkBrowserExecuteResult = z.infer<typeof sparkBrowserExecuteResultSchema>;

export const sparkUserInputOptionSchema = z
  .object({
    value: nonEmptyString,
    label: nonEmptyString,
    description: z.string().optional(),
    preview: z.string().optional(),
  })
  .strict();
export const sparkUserInputQuestionSchema = z
  .object({
    question: nonEmptyString,
    header: nonEmptyString,
    options: z.array(sparkUserInputOptionSchema).min(1),
    multiSelect: z.boolean().optional(),
  })
  .strict();
export type SparkUserInputQuestion = z.infer<typeof sparkUserInputQuestionSchema>;

export const sparkUserInputRequestParamsSchema = z
  .object({
    requestId: nonEmptyString,
    sessionId: nonEmptyString,
    turnId: nonEmptyString.optional(),
    toolCallId: nonEmptyString.optional(),
    toolName: nonEmptyString.optional(),
    prompt: z.string().optional(),
    questions: z.array(sparkUserInputQuestionSchema).min(1).optional(),
    input: z.unknown().optional(),
    origin: sparkInteractionRequestOriginSchema.optional(),
    schema: z.unknown().optional(),
  })
  .strict();
export type SparkUserInputRequestParams = z.infer<typeof sparkUserInputRequestParamsSchema>;

export const sparkUserInputResponseSchema = z
  .object({
    action: z.enum(["accept", "decline", "cancel"]),
    content: jsonObjectSchema.optional(),
    reason: z.string().optional(),
  })
  .strict();
export type SparkUserInputResponse = z.infer<typeof sparkUserInputResponseSchema>;

export const sparkProviderRuntimeHeadersRequestReasonSchema = z.enum(requestVerificationReasons);
export const sparkProviderRuntimeHeadersRequestParamsSchema = z
  .object({
    requestId: nonEmptyString,
    sessionId: nonEmptyString,
    turnId: nonEmptyString.optional(),
    workspace: forgeWorkspaceRefSchema,
    modelSelection: modelSelectionSchema,
    providerId: nonEmptyString,
    accountAccess: sparkProviderAccountAccessSchema.optional(),
    expectedAccountScope: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    rejectedProjectTokenFingerprint: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    reason: sparkProviderRuntimeHeadersRequestReasonSchema,
  })
  .strict();
export type SparkProviderRuntimeHeadersRequestParams = z.infer<
  typeof sparkProviderRuntimeHeadersRequestParamsSchema
>;

/** A cancel request applies only to this round of credential refresh in the same workspace/session. */
export const sparkProviderRuntimeHeadersCancelledSchema = z
  .object({
    requestId: nonEmptyString,
    sessionId: nonEmptyString,
    workspace: forgeWorkspaceRefSchema,
  })
  .strict();
export type SparkProviderRuntimeHeadersCancelled = z.infer<
  typeof sparkProviderRuntimeHeadersCancelledSchema
>;

// A standard JSON-RPC error keeps old schema compatibility, and no fields are added to the strictly validated response.
export const SPARK_PROVIDER_CONFIG_NETWORK_ERROR = -32032;
/**
 * The Host's reply code when a non-interactive account authentication token exchange finally fails with project_token_network_error / project_token_timeout;
 * the Agent accordingly counts this attempt into the model network_error retry budget. Other exchange failures are still answered with headersApplied:false.
 */
export const SPARK_PROVIDER_PROJECT_TOKEN_NETWORK_ERROR = -32033;

export const sparkProviderRuntimeHeadersErrorCode = {
  configNetwork: "request_verification_config_network",
  configInvalid: "request_verification_config_invalid",
} as const;

export const sparkProviderRuntimeHeadersResponseSchema = z.discriminatedUnion("headersApplied", [
  z
    .object({
      headersApplied: z.literal(true),
      // Merged reconnect: success must carry the authentication material of the current request, and not depend on the old Registry having been written.
      requestAuth: z
        .object({
          apiKey: nonEmptyString.optional(),
          apiKeyId: z.string().trim().min(1).optional(),
          accountScope: z
            .string()
            .regex(/^[a-f0-9]{64}$/)
            .optional(),
          headers: z.record(nonEmptyString, nonEmptyString).optional(),
        })
        .strict(),
      errorMessage: nonEmptyString.optional(),
    })
    .strict(),
  z
    .object({
      headersApplied: z.literal(false),
      errorMessage: nonEmptyString.optional(),
    })
    .strict(),
]);
export type SparkProviderRuntimeHeadersResponse = z.infer<
  typeof sparkProviderRuntimeHeadersResponseSchema
>;

// Official Server MCP authentication
// The Agent process is not the authority of user identity: it reports (pluginId, mcpKey, targetOrigin) to the host, and the host
// resolves the current Coding Plan credential and returns the identity headers for this request. The request side contains no secrets.
// Of the same kind as interaction/requestProviderRuntimeHeaders: initiated by the Agent, answered automatically by the host, zero UI.
//
// `consumer` defaults to `mcp-server` (an old agent does not carry the field), in which case `mcpKey` must be carried;
// `plugin-command` is a request initiated by an official plugin command process through the agent proxy endpoint, has no MCP, and carries no `mcpKey`,
// and the host resolves it as "plan optional": with no plan it gives only the Spark login identity (technical plan 5.8).
export const sparkOfficialMcpAuthHeadersRequestParamsSchema = z
  .object({
    requestId: nonEmptyString,
    workspace: forgeWorkspaceRefSchema,
    pluginId: nonEmptyString,
    consumer: z.enum(OFFICIAL_AUTH_CONSUMER_KINDS).optional(),
    mcpKey: nonEmptyString.optional(),
    targetOrigin: nonEmptyString,
  })
  .strict()
  .superRefine((params, ctx) => {
    const isCommand = params.consumer === "plugin-command";
    if (isCommand && params.mcpKey !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "plugin-command must not carry mcpKey",
        path: ["mcpKey"],
      });
    }
    if (!isCommand && params.mcpKey === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "mcpKey is required for mcp-server",
        path: ["mcpKey"],
      });
    }
  });
export type SparkOfficialMcpAuthHeadersRequestParams = z.infer<
  typeof sparkOfficialMcpAuthHeadersRequestParamsSchema
>;

/**
 * Failure reasons must be enumerable, to prevent callers from branching on text; so the response contains no errorMessage.
 *
 * `official_mcp_origin_untrusted` is the rejection reason of the host-side second check: `targetOrigin` is not equal to the current
 * Spark API origin. The judgment looks only at origin, and `pluginId` / `mcpKey` are used only for log attribution. Keeping it separate from "not logged in / no credential"
 * lets troubleshooting tell "rejected" from "no identity".
 */
export const sparkOfficialMcpAuthFailureReasonSchema = z.enum(
  OFFICIAL_MCP_AUTH_PORT_FAILURE_REASONS,
);

export const sparkOfficialMcpAuthHeadersResponseSchema = z.discriminatedUnion("ok", [
  z
    .object({
      ok: z.literal(true),
      headers: z.record(z.string(), z.string()),
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      reason: sparkOfficialMcpAuthFailureReasonSchema,
    })
    .strict(),
]);
export type SparkOfficialMcpAuthHeadersResponse = z.infer<
  typeof sparkOfficialMcpAuthHeadersResponseSchema
>;

// ── Plugin management (list + enable/disable) ──
// Mirrors the PluginMetadata of @spark/contracts, keeping only the serializable fields the UI needs.
export const sparkPluginOptionValueSchema = z.union([z.string(), z.number(), z.boolean()]);
export type SparkPluginOptionValue = z.infer<typeof sparkPluginOptionValueSchema>;
export const sparkPluginScopeSchema = z.enum(["user", "workspace"]);
export type SparkPluginScope = z.infer<typeof sparkPluginScopeSchema>;
export const sparkPluginHookDetailSchema = z
  .object({
    event: nonEmptyString,
    matcher: z.string().optional(),
    type: z.enum(["command", "process"]),
    command: nonEmptyString,
    args: z.array(z.string()).optional(),
    async: z.boolean().optional(),
    shell: z.union([z.literal(true), z.string()]).optional(),
    timeout: z.number().positive().optional(),
    timeoutMs: z.number().int().positive().optional(),
    statusMessage: z.string().optional(),
    sourcePath: z.string(),
    runnable: z.boolean(),
  })
  .strict();
export const sparkPluginUserConfigOptionSchema = z
  .object({
    default: sparkPluginOptionValueSchema.optional(),
    description: z.string().optional(),
    required: z.boolean().optional(),
    sensitive: z.boolean().optional(),
    title: z.string().optional(),
    type: z.enum(["string", "number", "boolean", "directory", "file"]).optional(),
  })
  .strict();
export type SparkPluginUserConfigOption = z.infer<typeof sparkPluginUserConfigOptionSchema>;

// The component types keep the same grouping order as the details dialog/market details: agent / command / skill / hook / mcp.
// Note: these three schemas must be defined before sparkPluginInfoSchema, because the components field of the latter (.strict()) references them.
export const sparkPluginComponentKindSchema = z.enum(["agent", "command", "skill", "hook", "mcp"]);
export type SparkPluginComponentKind = z.infer<typeof sparkPluginComponentKindSchema>;

export const sparkPluginComponentItemSchema = z
  .object({
    name: nonEmptyString,
    // The description comes from the component frontmatter (SKILL.md / command / agent) or the manifest; omitted when missing, and not forged.
    description: z.string().optional(),
  })
  .strict();
export const sparkPluginComponentGroupSchema = z
  .object({
    kind: sparkPluginComponentKindSchema,
    items: z.array(sparkPluginComponentItemSchema),
  })
  .strict();
export type SparkPluginComponentGroup = z.infer<typeof sparkPluginComponentGroupSchema>;

export const sparkPluginUiSurfaceSchema = z
  .object({
    pluginId: nonEmptyString,
    pluginName: nonEmptyString,
    id: nonEmptyString.max(128),
    title: z.union([nonEmptyString, z.record(z.string(), z.string())]),
    icon: z.string().optional(),
    // The runtime namespaced server name (plugin:<name>:<server>), usable directly with mcp/uiReadResource.
    server: nonEmptyString,
    resourceUri: nonEmptyString.max(2048),
    availability: z.literal("session"),
  })
  .strict();
export type SparkPluginUiSurface = z.infer<typeof sparkPluginUiSurfaceSchema>;

/**
 * The trust state of directory plugins declared by the project `plugins.dirs` (docs/plugins/workspace-plugin-dir-trust.md).
 * When pending the plugin is forcibly disabled; trusted means the local user-domain record matches the current declaration digest.
 */
export const sparkPluginWorkspaceTrustSchema = z
  .object({
    state: z.enum(["pending", "trusted"]),
    // The path of the plugin root relative to the workspace directory (`/` separated), also the locating key of the trust command.
    pluginRoot: nonEmptyString,
    declarationDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  })
  .strict();
export type SparkPluginWorkspaceTrust = z.infer<typeof sparkPluginWorkspaceTrustSchema>;

export const sparkPluginInfoSchema = z
  .object({
    id: nonEmptyString,
    name: nonEmptyString,
    description: z.string().optional(),
    version: z.string().optional(),
    enabled: z.boolean(),
    source: nonEmptyString,
    marketplace: nonEmptyString,
    // The author/homepage fallback fields of the manifest (plugin.json); the details page info area uses them as a fallback when the store listing is missing.
    author: z.string().optional(),
    authorUrl: z.string().optional(),
    homepage: z.string().optional(),
    skillCount: z.number().int().nonnegative().optional(),
    skillRootCount: z.number().int().nonnegative(),
    commandRootCount: z.number().int().nonnegative(),
    // The authoritative component list (name + optional description), obtained by the CLI enumerating the plugin root directory, independent of the enabled state.
    // Shown directly in the details UI, replacing the old fragile scheme of "count from the protocol, names by a UI-side join". optional for compatibility with old payloads.
    components: z.array(sparkPluginComponentGroupSchema).optional(),
    uiSurfaces: z.array(sparkPluginUiSurfaceSchema).optional(),
    declaredMcpServerNames: z.array(z.string()).optional(),
    hostMcpServerNames: z.array(z.string()).optional(),
    mcpServerNames: z.array(z.string()),
    hookDetails: z.array(sparkPluginHookDetailSchema).optional(),
    // #41a: a third-party plugin declared a hook, and it runs only after per-plugin consent; the digest identifies the current declaration,
    // and consent applies to this set of commands (see plugins/hookConsent).
    hookConsentRequired: z.boolean().optional(),
    hookDigest: z.string().optional(),
    rootPath: z.string(),
    // The plugin's persistent data directory (the CLI's PluginMetadata.dataPath, the same value as ${SPARK_PLUGIN_DATA}).
    // The extension's ctx.extension.dataPath takes only it, and the App does not assemble paths itself; absent when an old CLI does not report it.
    dataPath: z.string().optional(),
    userConfig: z.record(z.string(), sparkPluginUserConfigOptionSchema).optional(),
    configuredOptions: z.record(z.string(), sparkPluginOptionValueSchema).optional(),
    // Absent means the package is available; missing is used to keep a config row that was declared but not yet materialized on the target Host.
    packageStatus: z.literal("missing").optional(),
    rootSource: sparkPluginScopeSchema.optional(),
    enabledSource: sparkPluginScopeSchema.optional(),
    optionSources: z.record(z.string(), sparkPluginScopeSchema).optional(),
    workspaceTrust: sparkPluginWorkspaceTrustSchema.optional(),
  })
  .strict();
export type SparkPluginInfo = z.infer<typeof sparkPluginInfoSchema>;

export const sparkPluginDiagnosticSchema = z
  .object({
    code: z.string(),
    message: z.string(),
    severity: z.enum(["warning", "error"]).optional(),
    pluginId: z.string().optional(),
  })
  .strict();
export type SparkPluginDiagnostic = z.infer<typeof sparkPluginDiagnosticSchema>;

export const sparkPluginsListParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    configScope: sparkPluginScopeSchema.optional(),
  })
  .strict();
export const sparkPluginsListResultSchema = z
  .object({
    plugins: z.array(sparkPluginInfoSchema),
    diagnostics: z.array(sparkPluginDiagnosticSchema),
  })
  .strict();
export type SparkPluginsListResult = z.infer<typeof sparkPluginsListResultSchema>;

// Plugin UI panel entries
// A workspace-level read-only projection: the valid entries of `ui.surfaces[]` of enabled plugin manifests; the host re-fetches after plugins are enabled or disabled.
export const sparkPluginsListUiSurfacesParamsSchema = z
  .object({ workspace: forgeWorkspaceRefSchema })
  .strict();
export type SparkPluginsListUiSurfacesParams = z.infer<
  typeof sparkPluginsListUiSurfacesParamsSchema
>;
export const sparkPluginsListUiSurfacesResultSchema = z
  .object({ surfaces: z.array(sparkPluginUiSurfaceSchema) })
  .strict();
export type SparkPluginsListUiSurfacesResult = z.infer<
  typeof sparkPluginsListUiSurfacesResultSchema
>;

// Plugin conversation reference catalog (docs/plugin-reference-mention.md)
// Session-scoped read-only projection: with sessionId -> the identity catalog frozen when that Session was created;
// without it -> the workspace's current catalog (new draft Picker). Identity and capability fields stay
// identifiers-only, without rootPath/config etc.; the optional icon/displayName(I18n)/description(I18n)
// are only for UI display and Picker search, and take no part in identity, permissions or the runtime reminder.
export const sparkPluginReferenceCatalogEntrySchema = z
  .object({
    // Returned only by referenceCatalogWithCategory; the old entry keeps its original structure.
    category: nonEmptyString.optional(),
    pluginId: nonEmptyString,
    name: nonEmptyString,
    marketplace: nonEmptyString,
    icon: z.string().optional(),
    // The display-only localized display name projection of the store listing (following the icon precedent): lets the Picker search/show by
    // the Chinese display name; locale resolution reuses the plugin-display-name helper of shared.
    displayName: z.string().optional(),
    displayNameI18n: z.record(z.string(), z.string()).optional(),
    // For Picker display only, and does not enter capability identity or the model-only reminder.
    description: z.string().optional(),
    descriptionI18n: z.record(z.string(), z.string()).optional(),
    enabled: z.boolean(),
    // Non-empty = a V1 fail-closed conflict of sharing the manifest name with another enabled Plugin:
    // the Picker disables selection and shows the reason, and runtime resolution skips it as ambiguous.
    conflictingPluginIds: z.array(nonEmptyString),
    skillQualifiedNames: z.array(nonEmptyString),
    mcpServerNames: z.array(nonEmptyString),
    // When an old Host does not project this field it is treated as an empty array for compatibility; only the new Agent uses it for the reminder live intersection.
    subagentNames: z.array(nonEmptyString).default([]),
  })
  .strict();
export type SparkPluginReferenceCatalogEntry = z.infer<
  typeof sparkPluginReferenceCatalogEntrySchema
>;

export const sparkPluginsReferenceCatalogParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    // The Picker of an existing Session must carry sessionId to get the session-owned catalog;
    // when the session does not exist it fails closed as a protocol error, and silently falling back to the workspace authority is forbidden.
    sessionId: nonEmptyString.optional(),
  })
  .strict();
export type SparkPluginsReferenceCatalogParams = z.infer<
  typeof sparkPluginsReferenceCatalogParamsSchema
>;
export const sparkPluginsReferenceCatalogResultSchema = z
  .object({
    authority: z.enum(["session", "workspace"]),
    plugins: z.array(sparkPluginReferenceCatalogEntrySchema),
  })
  .strict();
export type SparkPluginsReferenceCatalogResult = z.infer<
  typeof sparkPluginsReferenceCatalogResultSchema
>;

// Skill conversation reference catalog
// A new draft reads the workspace's current directory; an existing Session reads the discovery result frozen when the AgentRuntime first initialized its context.
// This protocol carries only the Composer's read-only reference projection, does not replace Settings'
// Skill management interface, and does not persist a runtime snapshot.
export const forgeSkillReferenceCatalogEntrySchema = z
  .object({
    id: nonEmptyString,
    name: nonEmptyString,
    description: z.string(),
    path: nonEmptyString,
    scope: z.enum(["workspace", "user", "plugin"]),
    enabled: z.literal(true),
    pluginName: nonEmptyString.optional(),
  })
  .strict();
export type SparkSkillReferenceCatalogEntry = z.infer<typeof forgeSkillReferenceCatalogEntrySchema>;

export const forgeSkillsReferenceCatalogParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    // When sessionId is carried it must hit the resident Session in that process; an unknown Session fails closed,
    // and falling back to the workspace's current directory is forbidden, so that a new Skill is not leaked into an old conversation.
    sessionId: nonEmptyString.optional(),
  })
  .strict();
export type SparkSkillsReferenceCatalogParams = z.infer<
  typeof forgeSkillsReferenceCatalogParamsSchema
>;
export const forgeSkillsReferenceCatalogResultSchema = z
  .object({
    authority: z.enum(["session", "workspace"]),
    skills: z.array(forgeSkillReferenceCatalogEntrySchema),
  })
  .strict();
export type SparkSkillsReferenceCatalogResult = z.infer<
  typeof forgeSkillsReferenceCatalogResultSchema
>;

// The GUI hub for saved workflows
// Five workspace-level methods without a session, following the precedent of skills/referenceCatalog: each call scans afresh
// `<cwd>/.spark/workflows/` (a snapshot at mount time would miss hand-edited files). The shape aligns field by field with saved-workflow.ts of @spark/contracts
// - the dependency direction is contracts -> shared, so it is redeclared structurally here,
// rather than imported; the strict shapes on both sides are pinned to each other by the protocol tests on the bootstrap side.
export const sparkSavedWorkflowArgTypeSchema = z.enum(["string", "number", "boolean", "json"]);
export type SparkSavedWorkflowArgType = z.infer<typeof sparkSavedWorkflowArgTypeSchema>;
export const sparkSavedWorkflowArgDeclarationSchema = z
  .object({
    type: sparkSavedWorkflowArgTypeSchema,
    description: z.string().optional(),
    required: z.boolean().optional(),
    default: z.unknown().optional(),
  })
  .strict();
export type SparkSavedWorkflowArgDeclaration = z.infer<
  typeof sparkSavedWorkflowArgDeclarationSchema
>;
export const sparkSavedWorkflowArgsDeclarationSchema = z.record(
  z.string(),
  sparkSavedWorkflowArgDeclarationSchema,
);
export type SparkSavedWorkflowArgsDeclaration = z.infer<
  typeof sparkSavedWorkflowArgsDeclarationSchema
>;
export const sparkSavedWorkflowMetaSchema = z
  .object({
    description: nonEmptyString,
    whenToUse: nonEmptyString.optional(),
    args: sparkSavedWorkflowArgsDeclarationSchema.optional(),
  })
  .strict();
export type SparkSavedWorkflowMeta = z.infer<typeof sparkSavedWorkflowMetaSchema>;
// Two scope levels: the project level lands in `<cwd>/.spark/workflows/`, and the global level lands in `~/.spark/workflows/` on the agent machine. The scope is derived from the directory the file is in, and frontmatter does not store scope.
export const sparkSavedWorkflowScopeSchema = z.enum(["project", "global"]);
export type SparkSavedWorkflowScope = z.infer<typeof sparkSavedWorkflowScopeSchema>;
export const sparkSavedWorkflowEntrySchema = z
  .object({
    name: nonEmptyString,
    description: z.string(),
    whenToUse: z.string().optional(),
    args: sparkSavedWorkflowArgsDeclarationSchema.optional(),
    scope: sparkSavedWorkflowScopeSchema,
    path: nonEmptyString,
  })
  .strict();
export type SparkSavedWorkflowEntry = z.infer<typeof sparkSavedWorkflowEntrySchema>;
export const sparkSavedWorkflowInvalidEntrySchema = z
  .object({ path: nonEmptyString, reason: nonEmptyString })
  .strict();
export type SparkSavedWorkflowInvalidEntry = z.infer<typeof sparkSavedWorkflowInvalidEntrySchema>;
/** Illegal name / not found / bad frontmatter / read error: corresponding word for word to the four resolve failure states of the core store. */
export const sparkSavedWorkflowFailureReasonSchema = z.enum([
  "invalid_name",
  "not_found",
  "parse_error",
  "read_error",
]);
export type SparkSavedWorkflowFailureReason = z.infer<typeof sparkSavedWorkflowFailureReasonSchema>;
const sparkSavedWorkflowFailureSchema = z
  .object({
    ok: z.literal(false),
    reason: sparkSavedWorkflowFailureReasonSchema,
    detail: z.string().optional(),
  })
  .strict();

export const sparkWorkflowsListParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    // Defaults to `project` (the project level). When `global` is given, it scans this machine's `~/.spark/workflows/` instead; `workspace`
    // is still required, but is only the **carrier runtime**: the protocol handler does not read its path for the global level.
    scope: sparkSavedWorkflowScopeSchema.optional(),
  })
  .strict();
export type SparkWorkflowsListParams = z.infer<typeof sparkWorkflowsListParamsSchema>;
export const sparkWorkflowsListResultSchema = z
  .object({
    workflows: z.array(sparkSavedWorkflowEntrySchema),
    invalid: z.array(sparkSavedWorkflowInvalidEntrySchema),
    // The directory scanned (a local absolute path), returned even if the directory does not exist yet: the GUI's file watcher relies on it to watch.
    dir: nonEmptyString,
  })
  .strict();
export type SparkWorkflowsListResult = z.infer<typeof sparkWorkflowsListResultSchema>;

export const sparkWorkflowsGetParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    name: nonEmptyString,
    // Defaults to `project`; with `global` only this machine's global root is queried. The `workspace` semantics are the same as list (for the global level it is only a carrier).
    scope: sparkSavedWorkflowScopeSchema.optional(),
  })
  .strict();
export type SparkWorkflowsGetParams = z.infer<typeof sparkWorkflowsGetParamsSchema>;
export const sparkWorkflowsGetResultSchema = z.union([
  z
    .object({
      ok: z.literal(true),
      name: nonEmptyString,
      path: nonEmptyString,
      scope: sparkSavedWorkflowScopeSchema,
      meta: sparkSavedWorkflowMetaSchema,
      /** The script body (byte for byte after the frontmatter), i.e. the one that is type-checked and executed. */
      script: z.string(),
    })
    .strict(),
  sparkSavedWorkflowFailureSchema,
]);
export type SparkWorkflowsGetResult = z.infer<typeof sparkWorkflowsGetResultSchema>;

export const sparkWorkflowsUpdateMetaParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    name: nonEmptyString,
    meta: sparkSavedWorkflowMetaSchema,
    // Defaults to `project`; with `global` only the copy at this machine's global root is written. The `workspace` semantics are the same as list.
    scope: sparkSavedWorkflowScopeSchema.optional(),
  })
  .strict();
export type SparkWorkflowsUpdateMetaParams = z.infer<typeof sparkWorkflowsUpdateMetaParamsSchema>;
export const sparkWorkflowsUpdateMetaResultSchema = z.union([
  z.object({ ok: z.literal(true), path: nonEmptyString }).strict(),
  sparkSavedWorkflowFailureSchema,
]);
export type SparkWorkflowsUpdateMetaResult = z.infer<typeof sparkWorkflowsUpdateMetaResultSchema>;

export const sparkWorkflowsDeleteParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    name: nonEmptyString,
    // Defaults to `project`; with `global` the root is chosen by scope for deletion (roots[0] is no longer hard-coded). The `workspace` semantics are the same as list.
    scope: sparkSavedWorkflowScopeSchema.optional(),
  })
  .strict();
export type SparkWorkflowsDeleteParams = z.infer<typeof sparkWorkflowsDeleteParamsSchema>;
export const sparkWorkflowsDeleteResultSchema = z.union([
  z.object({ ok: z.literal(true), path: nonEmptyString }).strict(),
  sparkSavedWorkflowFailureSchema,
]);
export type SparkWorkflowsDeleteResult = z.infer<typeof sparkWorkflowsDeleteResultSchema>;

export const SPARK_WORKFLOWS_RUNS_MAX_LIMIT = 50;
export const sparkWorkflowsRunsParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    /** Only runs of this name (`dwf_run.name` literal equality); by default all runs of this project. */
    name: nonEmptyString.optional(),
    limit: z.number().int().min(1).max(SPARK_WORKFLOWS_RUNS_MAX_LIMIT),
    // Defaults to `project`: only runs with `dwf_run.cwd === workspacePath` are queried. With `global` it does **not** filter by cwd,
    // and takes the run history of that name across all projects (a global workflow runs in any project, so its history spans cwds); result rows carry `cwd`
    // for the GUI to label the project. The `workspace` semantics are the same as list (for the global level it is only a carrier).
    scope: sparkSavedWorkflowScopeSchema.optional(),
  })
  .strict();
export type SparkWorkflowsRunsParams = z.infer<typeof sparkWorkflowsRunsParamsSchema>;
// The vocabulary of three terminal states: errored = an error of the script, stopped = stopped (resumable).
export const sparkSavedWorkflowRunStatusSchema = z.enum([
  "pending",
  "running",
  "completed",
  "errored",
  "stopped",
]);
export type SparkSavedWorkflowRunStatus = z.infer<typeof sparkSavedWorkflowRunStatusSchema>;
export const sparkSavedWorkflowRunStopReasonSchema = z.enum([
  "user",
  "model",
  "provider",
  "interrupted",
  "superseded",
]);
export const sparkSavedWorkflowRunSchema = z
  .object({
    runId: nonEmptyString,
    name: z.string().optional(),
    status: sparkSavedWorkflowRunStatusSchema,
    // Present only when `status === "stopped"`.
    stopReason: sparkSavedWorkflowRunStopReasonSchema.optional(),
    createdAt: z.number(),
    updatedAt: z.number(),
    spentTokens: z.number(),
    /** The session that started it and the CreateWorkflow tool call: only with both can the instance details be opened from the hub. Old rows may lack them. */
    parentSessionId: z.string().optional(),
    toolCallId: z.string().optional(),
    args: z.record(z.string(), z.unknown()).optional(),
    // The project directory the run actually ran in (`dwf_run.cwd`). The global level's `workflows/runs` queries across cwds, and the GUI uses it to label
    // the project on each row; in the project-level variant it always equals workspacePath, and the GUI may ignore it. Old rows may lack it.
    cwd: z.string().optional(),
    // The **user-facing artifacts** published by this run: the hub's run history row draws a string of kind chips
    // after the status word, and the "recent artifacts" strip in the details page header takes this set from the most recent completed run.
    // Note on terms: the artifact here is output the script publishes for the user to see through `artifact.*`, not the script's top-level return value.
    // Carries only fields a chip can draw (<= 8 items, taking the newest version's metadata); bytes and entries are read on demand through v4 queries.
    // optional, following the precedent of `cwd` above: an old CLI does not send it, and one missing key is a degradation, not an error.
    artifacts: z
      .array(
        z
          .object({
            id: nonEmptyString,
            kind: z.enum(["file", "markdown", "chart", "table", "metrics", "board"]),
            title: z.string().optional(),
            version: z.number(),
            contentType: z.string().optional(),
          })
          .strict(),
      )
      .max(8)
      .optional(),
  })
  .strict();
export type SparkSavedWorkflowRun = z.infer<typeof sparkSavedWorkflowRunSchema>;
export const sparkWorkflowsRunsResultSchema = z
  .object({
    runs: z.array(sparkSavedWorkflowRunSchema),
    /** Present only when true: there are more runs that did not make it into this page (decided by fetching one extra, not length === limit). */
    truncated: z.literal(true).optional(),
  })
  .strict();
export type SparkWorkflowsRunsResult = z.infer<typeof sparkWorkflowsRunsResultSchema>;

// workflows/move: moves the same-named file at this machine's global root to the `workspace` project root. **One direction only**: project -> global is not a file move but the model's generalization ("promote to
// global" opens a new session in that project and saves again through SaveWorkflow), so there is no `to` parameter. Same machine and same user, rename first, EXDEV
// falls back to copy+unlink; moves byte by byte without changing content (frontmatter does not store scope); `move` does not overwrite: it refuses if the target already exists
// (overwriting is an action only SaveWorkflow has through the confirmation window, invariant 7). `workspace` is both the carrier runtime and the target project.
export const sparkWorkflowsMoveParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    name: nonEmptyString,
  })
  .strict();
export type SparkWorkflowsMoveParams = z.infer<typeof sparkWorkflowsMoveParamsSchema>;
export const sparkWorkflowsMoveResultSchema = z.union([
  z
    .object({
      ok: z.literal(true),
      /** The source landing path (the global root, before moving away). */
      from: nonEmptyString,
      /** The target landing path (the project root, where it is moved to). */
      to: nonEmptyString,
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      // target_exists: the target level already has the same name (move does not overwrite); not_found: the source level has no such name;
      // read_error / write_error: an I/O failure during the move; invalid_name: the name failed the up-front check.
      reason: z.enum(["invalid_name", "not_found", "target_exists", "read_error", "write_error"]),
      path: z.string().optional(),
      detail: z.string().optional(),
    })
    .strict(),
]);
export type SparkWorkflowsMoveResult = z.infer<typeof sparkWorkflowsMoveResultSchema>;

// Saving a workflow from a run (docs/dynamic-workflow/transcript-and-notifications.md "Saving the
// run, and running it again」）──
// The completion card's "Save directly" takes this path: **it takes no script, only runId**; the body to write is the script this run actually executed,
// which the agent reads from the journal record (`scriptText`). Not routing the script through the GUI has two consequences worth writing down:
// for a revised run, what is saved is the **one that settled it**, and an old conversation whose tool row input was trimmed to a preview by snapshotting can still save
// the same bytes. Name validity, overwrite, shadowing and type checking all reuse the same implementation as SaveWorkflow (invariant 3).
/** The other level already has a definition with the same name (a shadowing fact); aligned word for word with SavedWorkflowShadowing of contracts. */
export const sparkSavedWorkflowShadowingSchema = z.enum(["hides_global", "hidden_by_project"]);
export type SparkSavedWorkflowShadowing = z.infer<typeof sparkSavedWorkflowShadowingSchema>;

export const sparkWorkflowsSaveParamsSchema = z
  .object({
    // Dual use: it is both the carrier runtime and the project of this run: the journal is there, and the project root is also there.
    // The global level carries it too (unlike list/get where "global is only a carrier"): the script must be read from this agent's journal.
    workspace: forgeWorkspaceRefSchema,
    runId: nonEmptyString,
    name: nonEmptyString,
    meta: sparkSavedWorkflowMetaSchema,
    // Defaults to `project`.
    scope: sparkSavedWorkflowScopeSchema.optional(),
    // True only when the GUI has already shown the overwrite warning to the user; the default is "refuse if the target already exists"
    // - overwriting is the user's decision, not a side effect of a save (the same discipline as `workflows/move` not overwriting).
    overwrite: z.boolean().optional(),
  })
  .strict();
export type SparkWorkflowsSaveParams = z.infer<typeof sparkWorkflowsSaveParamsSchema>;
export const sparkWorkflowsSaveResultSchema = z.union([
  z
    .object({
      ok: z.literal(true),
      name: nonEmptyString,
      scope: sparkSavedWorkflowScopeSchema,
      path: nonEmptyString,
      /** Re-decided at the moment of writing, and not copied back from the `overwrite` in the input (the same source as SaveWorkflow's `overwritten`). */
      overwritten: z.boolean(),
      shadowing: sparkSavedWorkflowShadowingSchema.optional(),
    })
    .strict(),
  z
    .object({
      ok: z.literal(false),
      // run_not_found: the journal has no such run; script_missing: the old record did not store the script text;
      // target_exists: the target already exists and the caller did not say overwrite; compile_failed: type checking failed, and not a single byte was written.
      reason: z.enum([
        "invalid_name",
        "run_not_found",
        "script_missing",
        "target_exists",
        "compile_failed",
        "write_error",
      ]),
      path: z.string().optional(),
      detail: z.string().optional(),
    })
    .strict(),
]);
export type SparkWorkflowsSaveResult = z.infer<typeof sparkWorkflowsSaveResultSchema>;

// Which saved workflow a run corresponds to
// The completion card's "Saved" chip and "Run again" both ask this one question, and the answer is **derived, not recorded on the card**: reopening a
// session, saving from another window, or saving in the conversation all go through the same decision. The decision lives on the agent side, because both facts
// (the run's journal record and the definition on disk) are there; it returns the resolved entry, so one the user later deleted
// automatically stops counting.
/** Candidates transcribed from the conversation: the model saved with `SaveWorkflow` and claimed this run in the input. */
export const sparkWorkflowsForRunCandidateSchema = z
  .object({ name: nonEmptyString, scope: sparkSavedWorkflowScopeSchema.optional() })
  .strict();
export type SparkWorkflowsForRunCandidate = z.infer<typeof sparkWorkflowsForRunCandidateSchema>;
/** The candidate upper bound: the number of times a run is saved in one conversation is far smaller than it. */
export const SPARK_WORKFLOWS_FOR_RUN_MAX_CANDIDATES = 8;
export const sparkWorkflowsForRunParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    runId: nonEmptyString,
    candidates: z
      .array(sparkWorkflowsForRunCandidateSchema)
      .max(SPARK_WORKFLOWS_FOR_RUN_MAX_CANDIDATES)
      .optional(),
  })
  .strict();
export type SparkWorkflowsForRunParams = z.infer<typeof sparkWorkflowsForRunParamsSchema>;
export const sparkWorkflowsForRunResultSchema = z
  .object({
    /** The definition that matched; absent means this run has no corresponding saved workflow yet. */
    entry: sparkSavedWorkflowEntrySchema.optional(),
    /** Which rule matched (for diagnostics and tests; the UI looks only at whether entry is present). */
    match: z.enum(["candidate", "script", "name"]).optional(),
    /** The arguments used when this run ran (the journal as is), for "Run again" to prefill the argument window. */
    runArgs: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();
export type SparkWorkflowsForRunResult = z.infer<typeof sparkWorkflowsForRunResultSchema>;

// Trusted plugin resolution for recommended Prompts: the UI does not take apart stableId, nor infer installability from an old catalog snapshot.
export const sparkPluginSuggestedReferenceStatusSchema = z.enum([
  "ready",
  "disabled",
  "missing",
  "conflict",
  "unavailable",
]);
export type SparkPluginSuggestedReferenceStatus = z.infer<
  typeof sparkPluginSuggestedReferenceStatusSchema
>;
export const sparkPluginOperationStateSchema = z.enum([
  "checking",
  "refreshing",
  "installing",
  "enabling",
  "cancelling",
  "cancelled",
  "complete",
  "failed",
]);
export type SparkPluginOperationState = z.infer<typeof sparkPluginOperationStateSchema>;
export const sparkPluginOperationProgressNotificationSchema = z
  .object({
    operationId: nonEmptyString,
    state: z.literal("refreshing"),
  })
  .strict();
export type SparkPluginOperationProgressNotification = z.infer<
  typeof sparkPluginOperationProgressNotificationSchema
>;
export const sparkPluginsResolveSuggestedReferenceParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    stableId: nonEmptyString,
    operationId: nonEmptyString,
    clientMode: sparkDeliveryKindSchema,
    deliveryKind: sparkDeliveryKindSchema,
  })
  .strict();
export type SparkPluginsResolveSuggestedReferenceParams = z.infer<
  typeof sparkPluginsResolveSuggestedReferenceParamsSchema
>;
export const sparkPluginsSetEnabledParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    pluginId: nonEmptyString,
    enabled: z.boolean(),
    operationId: nonEmptyString.optional(),
    scope: sparkPluginScopeSchema.optional(),
  })
  .strict();
export const sparkPluginsSetEnabledResultSchema = z
  .object({
    plugin: sparkPluginInfoSchema,
    enabled: z.boolean(),
  })
  .strict();
export type SparkPluginsSetEnabledResult = z.infer<typeof sparkPluginsSetEnabledResultSchema>;

/** Trusts or revokes a project directory plugin; writes only the user-domain record of the target Host, and takes effect for new sessions. */
export const sparkPluginsWorkspaceTrustParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    pluginRoot: nonEmptyString,
    declarationDigest: z.string().regex(/^[a-f0-9]{64}$/u),
    trusted: z.boolean(),
  })
  .strict();
export const sparkPluginsWorkspaceTrustResultSchema = z
  .object({
    accepted: z.boolean(),
    reasonCode: z
      .enum(["workspace_plugin_declaration_changed", "workspace_plugin_trust_unavailable"])
      .optional(),
  })
  .strict();
export type SparkPluginsWorkspaceTrustResult = z.infer<
  typeof sparkPluginsWorkspaceTrustResultSchema
>;

/**
 * #41a (DECISIONS #41): consent to or revocation of a third-party plugin's hook commands. Consent binds to the hook
 * declaration digest shown at the time; if a plugin update changes the declaration, the old consent automatically expires. It writes only the user-domain record of the target Host,
 * and takes effect for new sessions.
 */
export const sparkPluginsHookConsentParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    pluginId: nonEmptyString,
    hookDigest: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
    consented: z.boolean(),
  })
  .strict();
export const sparkPluginsHookConsentResultSchema = z
  .object({
    accepted: z.boolean(),
    reasonCode: z.enum(["plugin_hooks_changed", "plugin_hook_consent_unavailable"]).optional(),
  })
  .strict();
export type SparkPluginsHookConsentResult = z.infer<typeof sparkPluginsHookConsentResultSchema>;

/**
 * The extension summary of a catalog entry (docs/plugins/plugin-publishing.md sections 4.2-4.3): the plugin API version range the plugin requires and
 * the permission tiers the extension requests. The CLI only passes through and keeps only these two keys; the App uses isExtensionEngineCompatible to judge.
 * grants is an open string array: a tier added later must not make an old App fail to parse the whole page.
 */
export const sparkPluginExtensionSummarySchema = z
  .object({
    engines: z.object({ forge: z.string().min(1) }).strict(),
    grants: z.array(z.string()),
  })
  .strict();
export type SparkPluginExtensionSummary = z.infer<typeof sparkPluginExtensionSummarySchema>;

// Store listing: display metadata carried by a catalog entry (display name/icon/category/author/links/hero/
// example prompts), all optional, and when missing the UI handles it by the degradation matrix (letter avatar/hide block/omit info row).
// i18n uses a `<field>I18n` map, and locale resolution reuses the plugin-display-name helper of shared.
/** The region a plugin store targets: `cn` is the domestic login entry, and `global` is the overseas login entry. */
export const sparkPluginStoreRegionSchema = z.enum(["cn", "global"]);
export type SparkPluginStoreRegion = z.infer<typeof sparkPluginStoreRegionSchema>;

export const sparkPluginStoreListingSchema = z
  .object({
    displayName: z.string().optional(),
    displayNameI18n: z.record(z.string(), z.string()).optional(),
    descriptionI18n: z.record(z.string(), z.string()).optional(),
    icon: z.string().optional(),
    category: z.string().optional(),
    publisherType: z.enum(["official", "community"]).optional(),
    author: z.string().optional(),
    authorUrl: z.string().optional(),
    homepage: z.string().optional(),
    privacyPolicy: z.string().optional(),
    termsOfService: z.string().optional(),
    heroImage: z.string().optional(),
    examplePrompts: z.array(z.string()).optional(),
    examplePromptsI18n: z.record(z.string(), z.array(z.string())).optional(),
    /**
     * A plugin that works well only with a paid plan: the marketplace catalog entry declares `requiresPaidPlan: true`,
     * and the UI shows a hint icon to the right of the title. It describes a "usage condition" and not "the plugin is a paid product" -
     * it takes no part in install gating or billing, and the naming is not bound to a specific plan product name.
     */
    requiresPaidPlan: z.boolean().optional(),
    /**
     * A plugin with an extension: appears only when plugins/overview carries includeExtensionSummary (the capability bit of section 4.3).
     * The listing of an installed plugin comes from the latest version entry of the catalog, so this is the latest version's summary.
     */
    extensionSummary: sparkPluginExtensionSummarySchema.optional(),
    /**
     * The region a catalog entry declares as visible: `cn` domestic, `global` overseas; absent means visible in all regions.
     * The CLI only passes these two values through (unknown values are dropped when the CLI reads the catalog), and the UI filters the store browse list by the current login region.
     */
    regions: z.array(sparkPluginStoreRegionSchema).optional(),
  })
  .strict();
export type SparkPluginStoreListing = z.infer<typeof sparkPluginStoreListingSchema>;

export const sparkPluginsResolveSuggestedReferenceResultSchema = z
  .object({
    stableId: nonEmptyString,
    status: sparkPluginSuggestedReferenceStatusSchema,
    marketplace: nonEmptyString.optional(),
    pluginName: nonEmptyString.optional(),
    sourceTrust: z.literal("official").optional(),
    // The optional display projection of the official Marketplace listing; it takes no part in identity, install or permission judgment.
    icon: z.string().optional(),
    listing: sparkPluginStoreListingSchema.optional(),
    diagnostics: z.array(sparkPluginDiagnosticSchema),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.status !== "ready" && value.status !== "disabled" && value.status !== "missing") {
      return;
    }
    if (!value.marketplace || !value.pluginName || value.sourceTrust !== "official") {
      context.addIssue({
        code: "custom",
        message: "actionable suggested Plugin results require trusted install identity",
      });
    }
  });
export type SparkPluginsResolveSuggestedReferenceResult = z.infer<
  typeof sparkPluginsResolveSuggestedReferenceResultSchema
>;

export const sparkPluginMarketplaceSummarySchema = z
  .object({
    id: nonEmptyString,
    name: nonEmptyString,
    source: jsonObjectSchema,
    description: z.string().optional(),
    lastUpdated: z.string().optional(),
    pluginCount: z.number().int().nonnegative(),
    isOfficial: z.boolean().optional(),
    // The catalog top-level featured curation list (the Featured area of the store's "public" segment).
    featured: z.array(z.string()).optional(),
    refreshFailure: z
      .object({
        code: z.string(),
        failedAt: z.string(),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type SparkPluginMarketplaceSummary = z.infer<typeof sparkPluginMarketplaceSummarySchema>;

export const sparkAvailablePluginSummarySchema = z
  .object({
    id: nonEmptyString,
    name: nonEmptyString,
    marketplace: nonEmptyString,
    description: z.string().optional(),
    version: z.string().optional(),
    installed: z.boolean(),
    componentTypes: z.array(z.string()).optional(),
    listing: sparkPluginStoreListingSchema.optional(),
  })
  .strict();
export type SparkAvailablePluginSummary = z.infer<typeof sparkAvailablePluginSummarySchema>;

export const sparkInstalledPluginSummarySchema = z
  .object({
    id: nonEmptyString,
    name: nonEmptyString,
    marketplace: nonEmptyString,
    description: z.string().optional(),
    version: z.string().optional(),
    enabled: z.boolean(),
    scope: sparkPluginScopeSchema,
    installPath: z.string().optional(),
    installedAt: z.string().optional(),
    componentTypes: z.array(z.string()).optional(),
    hookDetails: z.array(sparkPluginHookDetailSchema).optional(),
    updateStatus: z.enum(["none", "update-available", "version-changed"]).optional(),
    latestVersion: z.string().optional(),
    listing: sparkPluginStoreListingSchema.optional(),
  })
  .strict();
export type SparkInstalledPluginSummary = z.infer<typeof sparkInstalledPluginSummarySchema>;

export const sparkPluginsOverviewParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    configScope: sparkPluginScopeSchema.optional(),
    /** Wants the extensionSummary in the store info. Sent only to CLIs that declared pluginExtensionSummary (section 4.3). */
    includeExtensionSummary: z.boolean().optional(),
  })
  .strict();
export const sparkPluginsOverviewResultSchema = z
  .object({
    marketplaces: z.array(sparkPluginMarketplaceSummarySchema),
    availablePlugins: z.array(sparkAvailablePluginSummarySchema),
    installedPlugins: z.array(sparkInstalledPluginSummarySchema),
    restorableBuiltins: z.array(sparkAvailablePluginSummarySchema),
    diagnostics: z.array(sparkPluginDiagnosticSchema),
    capability: z
      .object({
        supported: z.boolean(),
        reason: z.string().optional(),
      })
      .strict(),
  })
  .strict();
export type SparkPluginsOverviewResult = z.infer<typeof sparkPluginsOverviewResultSchema>;

export const sparkPluginsMarketplaceAddParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    source: nonEmptyString,
    dryRun: z.boolean().optional(),
    operationId: nonEmptyString.optional(),
  })
  .strict();
export const sparkPluginsMarketplaceRemoveParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    marketplace: nonEmptyString,
  })
  .strict();
export const sparkPluginsMarketplaceUpdateParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    marketplace: nonEmptyString.optional(),
    operationId: nonEmptyString.optional(),
  })
  .strict();
export const sparkPluginsMarketplaceMutationResultSchema = z
  .object({
    marketplace: sparkPluginMarketplaceSummarySchema.optional(),
    marketplaces: z.array(sparkPluginMarketplaceSummarySchema).optional(),
    diagnostics: z.array(sparkPluginDiagnosticSchema).optional(),
  })
  .strict();
export type SparkPluginsMarketplaceMutationResult = z.infer<
  typeof sparkPluginsMarketplaceMutationResultSchema
>;

export const sparkPluginsInstallParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    pluginName: nonEmptyString,
    marketplace: nonEmptyString,
    scope: sparkPluginScopeSchema.optional(),
    dryRun: z.boolean().optional(),
    operationId: nonEmptyString.optional(),
  })
  .strict();
export const sparkPluginsCancelOperationParamsSchema = z
  .object({
    operationId: nonEmptyString,
  })
  .strict();
export type SparkPluginsCancelOperationParams = z.infer<
  typeof sparkPluginsCancelOperationParamsSchema
>;

export const sparkPluginsCancelOperationResultSchema = z
  .object({
    operationId: nonEmptyString,
    cancelled: z.boolean(),
  })
  .strict();
export type SparkPluginsCancelOperationResult = z.infer<
  typeof sparkPluginsCancelOperationResultSchema
>;
export const sparkPluginsUninstallParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    pluginId: nonEmptyString.optional(),
    pluginName: nonEmptyString.optional(),
    marketplace: nonEmptyString.optional(),
    removeCache: z.boolean().optional(),
  })
  .strict();
export const sparkPluginsInstallResultSchema = z
  .object({
    installedPlugins: z.array(sparkInstalledPluginSummarySchema),
    dependencyClosure: z.array(z.string()),
    diagnostics: z.array(sparkPluginDiagnosticSchema),
  })
  .strict();
export type SparkPluginsInstallResult = z.infer<typeof sparkPluginsInstallResultSchema>;

export const sparkPluginsUninstallResultSchema = z
  .object({
    removedPlugin: sparkInstalledPluginSummarySchema.optional(),
    diagnostics: z.array(sparkPluginDiagnosticSchema),
  })
  .strict();
export type SparkPluginsUninstallResult = z.infer<typeof sparkPluginsUninstallResultSchema>;

export const sparkPluginsUpdateParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    pluginId: nonEmptyString.optional(),
    marketplace: nonEmptyString.optional(),
  })
  .strict();
export const sparkPluginsRestoreBuiltinParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    pluginId: nonEmptyString,
  })
  .strict();
export const sparkPluginsRestoreBuiltinResultSchema = z
  .object({
    pluginId: nonEmptyString,
    diagnostics: z.array(sparkPluginDiagnosticSchema),
  })
  .strict();
export type SparkPluginsRestoreBuiltinResult = z.infer<
  typeof sparkPluginsRestoreBuiltinResultSchema
>;

export const sparkPluginsConfigureParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    pluginId: nonEmptyString,
    options: jsonObjectSchema,
    clearOptionKeys: z.array(nonEmptyString).optional(),
    scope: sparkPluginScopeSchema.optional(),
    dryRun: z.boolean().optional(),
  })
  .strict();
export const sparkPluginsConfigureResultSchema = z
  .object({
    pluginId: nonEmptyString,
    diagnostics: z.array(sparkPluginDiagnosticSchema),
  })
  .strict();
export type SparkPluginsConfigureResult = z.infer<typeof sparkPluginsConfigureResultSchema>;

export const sparkPluginsResetConfigParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    pluginId: nonEmptyString,
    scope: sparkPluginScopeSchema.optional(),
  })
  .strict();
export type SparkPluginsResetConfigParams = z.infer<typeof sparkPluginsResetConfigParamsSchema>;

export const sparkPluginsValidateParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    pluginName: nonEmptyString.optional(),
    marketplace: nonEmptyString.optional(),
    source: nonEmptyString.optional(),
  })
  .strict();
export const sparkPluginsValidateResultSchema = z
  .object({
    ok: z.boolean(),
    diagnostics: z.array(sparkPluginDiagnosticSchema),
    compatibility: z
      .object({
        runnable: z.array(z.string()),
        diagnosticOnly: z.array(z.string()),
        unsupported: z.array(z.string()),
      })
      .strict(),
  })
  .strict();
export type SparkPluginsValidateResult = z.infer<typeof sparkPluginsValidateResultSchema>;

// plugins/describe: enumerates a single plugin's component "name + description" on demand.
// An installed plugin reads the local cache directory; an uninstalled candidate is resolved on demand / the source is temporarily cloned, enumerated and then cleaned up.
export const sparkPluginsDescribeParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema,
    pluginName: nonEmptyString,
    marketplace: nonEmptyString,
  })
  .strict();
export const sparkPluginsDescribeResultSchema = z
  .object({
    components: z.array(sparkPluginComponentGroupSchema),
    diagnostics: z.array(sparkPluginDiagnosticSchema).optional(),
    // The display fallback fields of plugin.json inside the plugin package; the info area of the uninstalled candidate details page uses them as a fallback when the store listing is missing.
    metadata: z
      .object({
        author: z.string().optional(),
        authorUrl: z.string().optional(),
        homepage: z.string().optional(),
        version: z.string().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type SparkPluginsDescribeResult = z.infer<typeof sparkPluginsDescribeResultSchema>;

export const sparkAutomationScheduleRuleSchema = z
  .object({
    unit: z.enum(["minute", "hourly", "daily", "weekly", "monthly", "yearly"]),
    interval: z.number().int().positive(),
    hour: z.number().int().min(0).max(23),
    minute: z.number().int().min(0).max(59),
    anchorAt: z.number().int(),
    weekdays: z.array(z.number().int().min(0).max(6)).optional(),
    monthDays: z.array(z.number().int().min(1).max(31)).optional(),
    /** For yearly: a 1-12 human month. When absent it falls back to the month of anchorAt (compatible with old records that did not write this field). */
    months: z.array(z.number().int().min(1).max(12)).optional(),
    monthlyMode: z.enum(["date", "weekday"]).optional(),
  })
  .strict();
export type SparkAutomationScheduleRuleProtocol = z.infer<typeof sparkAutomationScheduleRuleSchema>;

/** The unit enum of the session-side long-interval periodic carrier (the same set as scheduleRule.unit). */
export const sparkAutomationIntervalUnitSchema = z.enum([
  "minute",
  "hourly",
  "daily",
  "weekly",
  "monthly",
  "yearly",
]);

export const sparkAutomationProtocolSchema = z
  .object({
    automationId: nonEmptyString,
    title: z.string(),
    cronExpr: nonEmptyString,
    prompt: nonEmptyString,
    modelSelection: modelSelectionSchema.optional(),
    mode: sparkTaskModeSchema.optional(),
    targetTaskId: nonEmptyString.optional(),
    enabled: z.boolean(),
    lifecycleStatus: z.enum(["active", "completed", "failed", "paused"]),
    nextRunAt: timestampMsSchema.optional(),
    lastRunAt: timestampMsSchema.optional(),
    runCount: z.number().int().nonnegative(),
    recurring: z.boolean(),
    maxRuns: z.number().int().positive().optional(),
    // A custom repeat rule; when absent scheduling falls back to parsing cronExpr. Session cards must read this field to show
    // real intervals that cron cannot express (such as every 50 hours or every 40 days, with cronExpr compatible only as 0 * * * *).
    scheduleRule: sparkAutomationScheduleRuleSchema.optional(),
  })
  .strict();
export type SparkAutomationProtocol = z.infer<typeof sparkAutomationProtocolSchema>;

export const sparkAutomationCreateParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema.optional(),
    title: z.string().optional(),
    cronExpr: nonEmptyString,
    relativeDelayMinutes: z.number().int().positive().max(525_600).optional(),
    prompt: nonEmptyString,
    modelSelection: modelSelectionSchema.optional(),
    mode: sparkTaskModeSchema.optional(),
    targetTaskId: nonEmptyString.optional(),
    botDeliveryTarget: sparkAutomationBotDeliveryTargetSchema.optional(),
    recurring: z.boolean().optional(),
    maxRuns: z.number().int().positive().optional(),
    // The session-side custom repeat carrier: every N minutes/hours/days/weeks/months/years is normalized through this field into the authoritative scheduleRule,
    // and cronExpr is only a legal compatibility display.
    intervalUnit: sparkAutomationIntervalUnitSchema.optional(),
    interval: z.number().int().min(1).max(200).optional(),
  })
  .strict()
  // intervalUnit and interval must be submitted as a pair (passing only one cannot determine the real interval).
  .refine((input) => (input.intervalUnit === undefined) === (input.interval === undefined), {
    message: "intervalUnit and interval must be set together",
    path: ["interval"],
  })
  // A periodic carrier conflicts with one-shot relative delay semantics, and passing both is forbidden.
  .refine((input) => input.intervalUnit === undefined || input.relativeDelayMinutes === undefined, {
    message: "intervalUnit cannot combine with a relative delayMinutes",
    path: ["intervalUnit"],
  })
  .refine((input) => input.intervalUnit === undefined || input.recurring !== false, {
    message: "intervalUnit is a recurring carrier and cannot combine with recurring=false",
    path: ["recurring"],
  })
  .refine((input) => input.intervalUnit === undefined || input.maxRuns === undefined, {
    message: "intervalUnit is a recurring carrier and cannot combine with maxRuns",
    path: ["maxRuns"],
  });
export type SparkAutomationCreateProtocolParams = z.infer<typeof sparkAutomationCreateParamsSchema>;

export const sparkAutomationCreateResultSchema = z
  .object({ automation: sparkAutomationProtocolSchema })
  .strict();
export type SparkAutomationCreateProtocolResult = z.infer<typeof sparkAutomationCreateResultSchema>;

export const sparkAutomationUpdateParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema.optional(),
    automationId: nonEmptyString,
    title: nonEmptyString.optional(),
    cronExpr: nonEmptyString.optional(),
    prompt: nonEmptyString.optional(),
    recurring: z.boolean().optional(),
    maxRuns: z.number().int().positive().nullable().optional(),
    // The session-side custom repeat carrier (the same semantics as the create side).
    intervalUnit: sparkAutomationIntervalUnitSchema.optional(),
    interval: z.number().int().min(1).max(200).optional(),
  })
  .strict()
  .refine(
    (input) =>
      input.title !== undefined ||
      input.cronExpr !== undefined ||
      input.prompt !== undefined ||
      input.recurring !== undefined ||
      input.maxRuns !== undefined ||
      input.intervalUnit !== undefined,
    { message: "automation update requires at least one field" },
  )
  .refine((input) => input.maxRuns !== null || input.recurring === true, {
    message: "clearing maxRuns requires recurring=true",
    path: ["maxRuns"],
  })
  .refine((input) => input.recurring !== true || typeof input.maxRuns !== "number", {
    message: "recurring=true cannot be combined with a numeric maxRuns",
    path: ["maxRuns"],
  })
  // intervalUnit and interval must be submitted as a pair (the same semantics as the create side).
  .refine((input) => (input.intervalUnit === undefined) === (input.interval === undefined), {
    message: "intervalUnit and interval must be set together",
    path: ["interval"],
  })
  .refine((input) => input.intervalUnit === undefined || input.recurring !== false, {
    message: "intervalUnit is a recurring carrier and cannot combine with recurring=false",
    path: ["recurring"],
  })
  .refine(
    (input) =>
      input.intervalUnit === undefined ||
      input.maxRuns === undefined ||
      (input.maxRuns === null && input.recurring === true),
    {
      message:
        "intervalUnit is a recurring carrier and only allows maxRuns=null with recurring=true",
      path: ["maxRuns"],
    },
  );
export type SparkAutomationUpdateProtocolParams = z.infer<typeof sparkAutomationUpdateParamsSchema>;
export const sparkAutomationUpdateResultSchema = z
  .object({ automation: sparkAutomationProtocolSchema })
  .strict();
export type SparkAutomationUpdateProtocolResult = z.infer<typeof sparkAutomationUpdateResultSchema>;

export const sparkAutomationListParamsSchema = z
  .object({ workspace: forgeWorkspaceRefSchema.optional() })
  .strict();
export type SparkAutomationListProtocolParams = z.infer<typeof sparkAutomationListParamsSchema>;
export const sparkAutomationListResultSchema = z
  .object({ automations: z.array(sparkAutomationProtocolSchema) })
  .strict();
export type SparkAutomationListProtocolResult = z.infer<typeof sparkAutomationListResultSchema>;

export const sparkAutomationCheckTaskBindingParamsSchema = z
  .object({ workspace: forgeWorkspaceRefSchema.optional(), targetTaskId: nonEmptyString })
  .strict();
export type SparkAutomationCheckTaskBindingProtocolParams = z.infer<
  typeof sparkAutomationCheckTaskBindingParamsSchema
>;
export const sparkAutomationCheckTaskBindingResultSchema = z
  .object({ bound: z.boolean() })
  .strict();
export type SparkAutomationCheckTaskBindingProtocolResult = z.infer<
  typeof sparkAutomationCheckTaskBindingResultSchema
>;

export const sparkAutomationDeleteParamsSchema = z
  .object({ workspace: forgeWorkspaceRefSchema.optional(), automationId: nonEmptyString })
  .strict();
export type SparkAutomationDeleteProtocolParams = z.infer<typeof sparkAutomationDeleteParamsSchema>;
export const sparkAutomationDeleteResultSchema = z.object({ deleted: z.boolean() }).strict();
export type SparkAutomationDeleteProtocolResult = z.infer<typeof sparkAutomationDeleteResultSchema>;

// Self-pause of an execution round (CronPauseSelf): automationId comes from the CLI loop state, and the Host only does a conditional pause within the current workspace
// (only active and enabled turn to paused) and reports whether it took effect.
export const sparkAutomationPauseParamsSchema = z
  .object({ workspace: forgeWorkspaceRefSchema.optional(), automationId: nonEmptyString })
  .strict();
export type SparkAutomationPauseProtocolParams = z.infer<typeof sparkAutomationPauseParamsSchema>;
export const sparkAutomationPauseResultSchema = z.object({ paused: z.boolean() }).strict();
export type SparkAutomationPauseProtocolResult = z.infer<typeof sparkAutomationPauseResultSchema>;

// ---- Off-Peak (idle-time tasks) in-session creation protocol ----
// Side by side with the automation sibling (an independent domain; reusing each other's markers/tables is forbidden). The workspace is injected by the host side from the
// negotiated workspace of the current session. permissionMode opens only the product's
// four-level vocabulary (D29-4); the default resolution is on the host side (D49-4: yolo / last of allowed_models / highest reasoning level).
export const sparkOffPeakPermissionModeSchema = z.enum([
  "build",
  "edit",
  "plan",
  "yolo",
  "guarded",
]);
export type SparkOffPeakProtocolPermissionMode = z.infer<typeof sparkOffPeakPermissionModeSchema>;

export const sparkOffPeakCreateParamsSchema = z
  .object({
    workspace: forgeWorkspaceRefSchema.optional(),
    title: nonEmptyString,
    prompt: nonEmptyString,
    permissionMode: sparkOffPeakPermissionModeSchema.optional(),
    model: nonEmptyString.optional(),
    thoughtLevel: nonEmptyString.optional(),
    // In-session creation binds to the current session (aligned with targetTaskId of automation/create), filled in by the CLI port.
    boundSessionId: nonEmptyString.optional(),
  })
  .strict();
export type SparkOffPeakCreateProtocolParams = z.infer<typeof sparkOffPeakCreateParamsSchema>;

// The protocol-side task snapshot: the minimal field surface of the end-of-round card and OffPeakList.
// serverTicketId is not exposed (forbidden to cross the boundary).
export const sparkOffPeakTaskSnapshotSchema = z
  .object({
    offPeakTaskId: nonEmptyString,
    title: z.string(),
    status: z.enum(["queued", "paused", "running", "completed", "failed", "cancelled"]),
    queuePosition: z.number().int().positive().optional(),
    sessionId: nonEmptyString.optional(),
    createdAt: z.number().int().nonnegative(),
  })
  .strict();
export type SparkOffPeakTaskProtocolSnapshot = z.infer<typeof sparkOffPeakTaskSnapshotSchema>;

// Failure classification stays faithful across protocols (mirroring the discriminated union of shared OffPeakTaskCreateResult; errors are not degraded to strings).
// A failed model allowlist pre-check reuses the client_validation classification + errorCode "model_not_allowed", without extending the classification enum.
export const sparkOffPeakCreateResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), task: sparkOffPeakTaskSnapshotSchema }).strict(),
  z
    .object({
      ok: z.literal(false),
      failureStage: z.enum(["client_validation", "ticket_request", "local_persist"]),
      errorCategory: z.enum([
        "client_validation",
        "eligibility_3101",
        "quota_3103",
        "network",
        "invalid_response",
        "local_persist",
        "unknown",
      ]),
      errorCode: z.string(),
    })
    .strict(),
]);
export type SparkOffPeakCreateProtocolResult = z.infer<typeof sparkOffPeakCreateResultSchema>;

export const sparkOffPeakListParamsSchema = z
  .object({ workspace: forgeWorkspaceRefSchema.optional() })
  .strict();
export type SparkOffPeakListProtocolParams = z.infer<typeof sparkOffPeakListParamsSchema>;
export const sparkOffPeakListResultSchema = z
  .object({ tasks: z.array(sparkOffPeakTaskSnapshotSchema) })
  .strict();
export type SparkOffPeakListProtocolResult = z.infer<typeof sparkOffPeakListResultSchema>;

// The lifecycle of a Session runtime instance; different from session/stop (stop generation).
export const sessionLifecycleParamsSchema = z.object({ sessionId: z.string().min(1) }).strict();
export const sessionLifecycleActivationParamsSchema = sessionLifecycleParamsSchema.extend({
  workspace: forgeWorkspaceRefSchema.optional(),
});
export const sessionLifecycleStateSchema = z.enum([
  "unloaded",
  "starting",
  "ready",
  "stopping",
  "faulted",
]);
export const sessionLifecycleOperationSchema = z.enum(["ensureReady", "stop", "restart"]);
export const sessionLifecycleFailureSchema = z
  .object({
    operation: sessionLifecycleOperationSchema,
    code: z.string(),
    message: z.string(),
  })
  .strict();
export const sessionLifecycleSnapshotSchema = z
  .object({
    sessionId: z.string().min(1),
    state: sessionLifecycleStateSchema,
    generation: z.number().int().nonnegative().default(0),
    revision: z.number().int().nonnegative().default(0),
    lastError: sessionLifecycleFailureSchema.nullable(),
  })
  .strict();
export const sessionLifecycleResultSchema = z.object({ completed: z.literal(true) }).strict();
export type SessionLifecycleState = z.infer<typeof sessionLifecycleStateSchema>;
export type SessionLifecycleOperation = z.infer<typeof sessionLifecycleOperationSchema>;
export type SessionLifecycleFailure = z.infer<typeof sessionLifecycleFailureSchema>;
export type SessionLifecycleSnapshot = z.infer<typeof sessionLifecycleSnapshotSchema>;

export const forgeProtocolMethods = {
  appControlListProjects: appControlProtocol.listProjects.method,
  appControlListSessions: appControlProtocol.listSessions.method,
  appControlReadSession: appControlProtocol.readSession.method,
  appControlCreateSession: appControlProtocol.createSession.method,
  appControlForkSession: appControlProtocol.forkSession.method,
  appControlSendToSession: appControlProtocol.sendToSession.method,
  appControlWaitSessions: appControlProtocol.waitSessions.method,
  appControlInterruptSession: appControlProtocol.interruptSession.method,
  appControlRenameSession: appControlProtocol.renameSession.method,
  appControlOpenSession: appControlProtocol.openSession.method,
  appControlSetSessionArchived: appControlProtocol.setSessionArchived.method,
  appControlSetSessionPinned: appControlProtocol.setSessionPinned.method,
  appControlCancel: appControlCancelMethod,
  sessionLifecycleChanged: "session/lifecycle/changed",
  sessionLifecycleGetState: "session/lifecycle/getState",
  sessionLifecycleEnsureReady: "session/lifecycle/ensureReady",
  sessionLifecycleStop: "session/lifecycle/stop",
  sessionLifecycleRestart: "session/lifecycle/restart",
  runtimeCapabilities: "runtime/capabilities",
  computerUseOperationEvent: "computer-use/operation-event",
  sessionCreate: "session/create",
  sessionResume: "session/resume",
  sessionList: "session/list",
  sessionSubagents: "session/subagents",
  sessionRequestRuntimePreferences: "session/requestRuntimePreferences",
  subagentsReadRuntimeConfig: "subagents/readRuntimeConfig",
  sessionReadReplyLanguage: "session/readReplyLanguage",
  sessionRead: "session/read",
  sessionMessages: "session/messages",
  sessionEvents: "session/events",
  sessionDebug: "session/debug",
  sessionSubscribe: "session/subscribe",
  // @deprecated (partial): the main send path has converged on v4 sendText; only the adapter attachment
  // fallback branch still consumes it (the v4 attachmentRef upload/deposit command surface is not modeled), to be removed once the attachment command surface lands.
  sessionSend: "session/send",
  // @deprecated: the host client method is deleted (stop has converged on the v4 stop command).
  // The wire case is kept for compatibility (the transport bypass list still references it), and is removed together when the old word is deleted as a whole.
  sessionStop: "session/stop",
  // @deprecated: the host client method is deleted (converged on the v4 cancelBackgroundWork command).
  // The wire case is kept for compatibility, and is removed together when the old word is deleted as a whole.
  sessionCancelBackgroundTask: "session/cancelBackgroundTask",
  // @deprecated: the host client method is deleted (the v4 forkAssistant native handler calls the server-operations.forkSession op directly through
  // the forkSessionAtMessage hook). The wire case and
  // the fork params/result schema are kept = the op's surviving surface; the fork record belongs to the v4 native rewrite.
  sessionFork: "session/fork",
  sessionCompact: "session/compact",
  sessionGoal: "session/goal",
  sessionClose: "session/close",
  sessionReleaseUnderDirectory: "session/releaseUnderDirectory",
  // setModel is still consumed by the legacy desktop path of sparkSessionService; replayable
  // switchModelConfig now resolves the Selection directly from the target Environment Registry.
  sessionSetModel: "session/setModel",
  // The thinking depth/mode of the replayable facade has converged on v4 switchModelConfig/
  // switchCollaborationMode; the remaining consumers = sparkSessionService (the desktop legacy path, to be cleared as
  // the desktop v4 UI wraps up) and the leftover auto value of setMode (the v4 value domain deliberately excludes auto).
  sessionSetThoughtLevel: "session/setThoughtLevel",
  sessionSetMode: "session/setMode",
  // v128: AI comment watch review. Detection only stages; listing feeds the in-app review card, and resolve
  // carries Chasin's explicit per-comment decision: "approve" sends the comment as his message (and settles the
  // marker only once the send is admitted), "dismiss" drops it. A file change alone never reaches these.
  aiCommentWatchListStaged: "aiCommentWatch/listStaged",
  aiCommentWatchResolve: "aiCommentWatch/resolve",
  workspaceReadPresentation: "workspace/readPresentation",
  workspaceHookTrustGrant: "workspace/hooks/trustGrant",
  // The process-level Account Provider Config is separate from the workspace run directory.
  providerUpdateAccountConfig: "provider/updateAccountConfig",
  providerRefreshRegistry: "provider/refreshRegistry",
  workspaceUpdateInteractionPreferences: "workspace/updateInteractionPreferences",
  workspaceUpdateModelIoPreferences: "workspace/updateModelIoPreferences",
  // The Off-Peak tool surface gate is a workspace-level fact (gray rollout + local/remote), synced by the host when the agent is ready;
  // the CLI reads it uniformly for legacy create/resume and v4 cold recovery. An old CLI's method-not-found -> the host degrades and ignores it.
  workspaceUpdateOffPeakToolPolicy: "workspace/updateOffPeakToolPolicy",
  // Dynamic workflow gray rollout gate: the same sync pattern as Off-Peak.
  workspaceUpdateDynamicWorkflowPolicy: "workspace/updateDynamicWorkflowPolicy",
  // The LLM execution surface is in the CLI, so a direct connection is infeasible; consumed only inside services
  // (commit message), to be removed once the v4 workspace query/command surface covers it.
  workspaceGenerateText: "workspace/generateText",
  workspaceCancelGenerateText: "workspace/cancelGenerateText",
  providerTestModelConnectivity: "provider/testModelConnectivity",
  mcpList: "mcp/list",
  workspaceMcpTrust: "workspace/mcp/trust",
  mcpReadResource: "mcp/readResource",
  mcpUiOpenInstance: "mcp/uiOpenInstance",
  mcpUiCloseInstance: "mcp/uiCloseInstance",
  mcpUiValidateInstance: "mcp/uiValidateInstance",
  mcpUiSampling: "mcp/uiSampling",
  mcpUiCancelSampling: "mcp/uiCancelSampling",
  mcpUiCallTool: "mcp/uiCallTool",
  mcpUiCancelCall: "mcp/uiCancelCall",
  mcpUiReadResource: "mcp/uiReadResource",
  mcpUiListResources: "mcp/uiListResources",
  mcpUiListResourceTemplates: "mcp/uiListResourceTemplates",
  mcpUiSubscribeResource: "mcp/uiSubscribeResource",
  mcpUiUnsubscribeResource: "mcp/uiUnsubscribeResource",
  // App-Provided Tools: page tool registration / deregistration, and model call claim / return (mailbox delivery goes through the v4 live delta).
  mcpUiRegisterAppTools: "mcp/uiRegisterAppTools",
  mcpUiUnregisterAppTools: "mcp/uiUnregisterAppTools",
  mcpUiClaimAppToolCall: "mcp/uiClaimAppToolCall",
  mcpUiResolveAppToolCall: "mcp/uiResolveAppToolCall",
  pluginsList: "plugins/list",
  pluginsReferenceCatalog: "plugins/referenceCatalog",
  pluginsListUiSurfaces: "plugins/listUiSurfaces",
  pluginsReferenceCatalogWithCategory: "plugins/referenceCatalogWithCategory",
  skillsReferenceCatalog: "skills/referenceCatalog",
  // The GUI hub for saved workflows: workspace-level, no session.
  workflowsList: "workflows/list",
  workflowsGet: "workflows/get",
  workflowsUpdateMeta: "workflows/updateMeta",
  workflowsDelete: "workflows/delete",
  workflowsRuns: "workflows/runs",
  // Moves a same-named file between the project level / global level.
  workflowsMove: "workflows/move",
  // The completion card's "Save directly" and "Saved" decisions (docs/dynamic-workflow/transcript-and-notifications.md):
  // the former takes the script from the journal by runId and writes it to disk, and the latter answers "which saved workflow does this run correspond to".
  workflowsSave: "workflows/save",
  workflowsForRun: "workflows/forRun",
  pluginsResolveSuggestedReference: "plugins/resolveSuggestedReference",
  pluginsSetEnabled: "plugins/setEnabled",
  pluginsWorkspaceTrust: "plugins/workspaceTrust",
  pluginsHookConsent: "plugins/hookConsent",
  pluginsOverview: "plugins/overview",
  pluginsMarketplaceAdd: "plugins/marketplace/add",
  pluginsMarketplaceRemove: "plugins/marketplace/remove",
  pluginsMarketplaceUpdate: "plugins/marketplace/update",
  pluginsInstall: "plugins/install",
  pluginsCancelOperation: "plugins/cancelOperation",
  pluginsUninstall: "plugins/uninstall",
  pluginsUpdate: "plugins/update",
  pluginsRestoreBuiltin: "plugins/restoreBuiltin",
  pluginsConfigure: "plugins/configure",
  pluginsResetConfig: "plugins/resetConfig",
  pluginsValidate: "plugins/validate",
  pluginsDescribe: "plugins/describe",
  // The extension settings capability reads this plugin's effective user layer values (including sensitive values); an old CLI's method-not-found -> the App treats it as unsupported.
  pluginsReadUserOptions: "plugins/readUserOptions",
  // MCP tool candidates of the composer `@` panel: calls plugin tools only on sessions in memory; an old CLI's method-not-found -> this group is not shown.
  pluginsMentionItems: "plugins/mentionItems",
  automationCreate: "automation/create",
  topicResourceRead: "topic/resource/read",
  channelReply: "bot/channel/reply",
  topicResourceCancel: "topic/resource/cancel",
  automationUpdate: "automation/update",
  automationCheckTaskBinding: "automation/checkTaskBinding",
  automationList: "automation/list",
  automationDelete: "automation/delete",
  automationPause: "automation/pause",
  // Off-Peak in-session creation: an independent method family side by side with the automation sibling.
  offPeakCreate: "offPeak/create",
  offPeakList: "offPeak/list",
  // @deprecated: host consumption is cleared (sparkAgentService now goes through v4/usage/stats).
  // Only the CLI server's wire compatibility case remains; it is removed together when the old word is deleted as a whole.
  usageStats: "usage/stats",
  // The Spark Protocol exposes only session-first methods to the agent; task is a UI projection concept and must not leak into protocol method names.
  // @deprecated: the host now goes through v4/conversation/usage; to be removed together with usage/stats later.
  sessionUsage: "session/usage",
  // Resource manager: the CLI reports the pids of its MCP child processes and plugin ownership (pure memory, no I/O), and sampling is done on the Host side.
  processChildProcesses: "process/childProcesses",
  processNetworkCapture: "process/networkCapture",
  interactionRequestPermission: "interaction/requestPermission",
  interactionRequestUserInput: "interaction/requestUserInput",
  interactionRequestProviderRuntimeHeaders: "interaction/requestProviderRuntimeHeaders",
  interactionRequestOfficialMcpAuthHeaders: "interaction/requestOfficialMcpAuthHeaders",
  interactionRequestCredentialCipher: "interaction/requestCredentialCipher",
  // A browser-use reverse request is initiated by the agent, and the host forwards it to the CDP executor in main.
  interactionBrowserList: "interaction/browserList",
  interactionBrowserExecute: "interaction/browserExecute",
} as const;

export type ForgeProtocolMethod = (typeof forgeProtocolMethods)[keyof typeof forgeProtocolMethods];

export const forgeProtocolEmptyResultSchema = z.object({}).strict();

// The latest V4 main chain no longer depends on the old full method table; only the minimal contract set still consumed by compatibility tests and the browser broker
// is kept here, to avoid reintroducing removed legacy methods.
export const forgeProtocolSessionMethodContracts = {
  [forgeProtocolMethods.mcpUiOpenInstance]: {
    params: sparkMcpUiOpenInstanceParamsSchema,
    result: sparkMcpUiOpenInstanceResultSchema,
  },
  [forgeProtocolMethods.mcpUiCloseInstance]: {
    params: sparkMcpUiCloseInstanceParamsSchema,
    result: sparkMcpUiCloseInstanceResultSchema,
  },
  [forgeProtocolMethods.mcpUiValidateInstance]: {
    params: sparkMcpUiCloseInstanceParamsSchema,
    result: sparkMcpUiResourceSubscriptionResultSchema,
  },
  [forgeProtocolMethods.workspaceHookTrustGrant]: {
    params: sparkWorkspaceHookTrustGrantParamsSchema,
    result: sparkWorkspaceHookTrustGrantResultSchema,
  },
  [forgeProtocolMethods.workspaceMcpTrust]: {
    params: sparkWorkspaceMcpTrustParamsSchema,
    result: sparkWorkspaceMcpTrustResultSchema,
  },
  [forgeProtocolMethods.mcpList]: {
    params: sparkMcpListParamsSchema,
    result: sparkMcpListResultSchema,
  },
  [forgeProtocolMethods.mcpReadResource]: {
    params: sparkMcpReadResourceParamsSchema,
    result: sparkMcpReadResourceResultSchema,
  },
  [forgeProtocolMethods.mcpUiSampling]: {
    params: sparkMcpUiSamplingParamsSchema,
    result: sparkMcpUiSamplingResultSchema,
  },
  [forgeProtocolMethods.mcpUiCancelSampling]: {
    params: sparkMcpUiCancelSamplingParamsSchema,
    result: sparkMcpUiCancelCallResultSchema,
  },
  [forgeProtocolMethods.mcpUiCallTool]: {
    params: sparkMcpUiCallToolParamsSchema,
    result: sparkMcpUiCallToolResultSchema,
  },
  [forgeProtocolMethods.mcpUiCancelCall]: {
    params: sparkMcpUiCancelCallParamsSchema,
    result: sparkMcpUiCancelCallResultSchema,
  },
  [forgeProtocolMethods.mcpUiReadResource]: {
    params: sparkMcpUiReadResourceParamsSchema,
    result: sparkMcpUiReadResourceResultSchema,
  },
  [forgeProtocolMethods.mcpUiListResources]: {
    params: sparkMcpUiListResourcesParamsSchema,
    result: sparkMcpUiListResourcesResultSchema,
  },
  [forgeProtocolMethods.mcpUiListResourceTemplates]: {
    params: sparkMcpUiListResourcesParamsSchema,
    result: sparkMcpUiListResourceTemplatesResultSchema,
  },
  [forgeProtocolMethods.mcpUiSubscribeResource]: {
    params: sparkMcpUiResourceSubscriptionParamsSchema,
    result: sparkMcpUiResourceSubscriptionResultSchema,
  },
  [forgeProtocolMethods.mcpUiUnsubscribeResource]: {
    params: sparkMcpUiResourceSubscriptionParamsSchema,
    result: sparkMcpUiResourceSubscriptionResultSchema,
  },
  [forgeProtocolMethods.mcpUiRegisterAppTools]: {
    params: sparkMcpUiRegisterAppToolsParamsSchema,
    result: sparkMcpUiRegisterAppToolsResultSchema,
  },
  [forgeProtocolMethods.mcpUiUnregisterAppTools]: {
    params: sparkMcpUiUnregisterAppToolsParamsSchema,
    result: sparkMcpUiUnregisterAppToolsResultSchema,
  },
  [forgeProtocolMethods.mcpUiClaimAppToolCall]: {
    params: sparkMcpUiClaimAppToolCallParamsSchema,
    result: sparkMcpUiAppToolAcceptedResultSchema,
  },
  [forgeProtocolMethods.mcpUiResolveAppToolCall]: {
    params: sparkMcpUiResolveAppToolCallParamsSchema,
    result: sparkMcpUiAppToolAcceptedResultSchema,
  },
  [forgeProtocolMethods.interactionBrowserList]: {
    params: sparkBrowserListParamsSchema,
    result: sparkBrowserListResultSchema,
  },
  [forgeProtocolMethods.interactionBrowserExecute]: {
    params: sparkBrowserExecuteParamsSchema,
    result: sparkBrowserExecuteResultSchema,
  },
} as const satisfies Partial<
  Record<ForgeProtocolMethod, { params: z.ZodTypeAny; result: z.ZodTypeAny }>
>;

export type ForgeProtocolSessionMethodContract =
  (typeof forgeProtocolSessionMethodContracts)[keyof typeof forgeProtocolSessionMethodContracts];

// The startup entry's independent storage command and strict result schema, sharing one contract with the CLI.
export {
  STORAGE_MIGRATION_COMMAND,
  storageMigrationReportSchema,
} from "../sqlite-migrations/contract.js";

/** A private control frame only for the storage preparation child process; raw paths do not enter business events or telemetry. */
export const forgeStoragePreparationFrameSchema = z.discriminatedUnion("method", [
  z
    .object({
      method: z.literal("startup/storagePath"),
      params: z.object({ path: z.string().min(1).max(32768) }).strict(),
    })
    .strict(),
  z
    .object({ method: z.literal("startup/storagePrepared"), params: z.object({}).strict() })
    .strict(),
  z
    .object({ method: z.literal("startup/storageState"), params: forgeStorageStartupStateSchema })
    .strict(),
]);
export const forgeStoragePathReadySchema = z
  .object({ method: z.literal("startup/storagePathReady"), reuse: z.boolean().optional() })
  .strict();

// The strict fact contract of desktop local TTFT; a checkpoint cannot replace the actual content frame.
export { localTtftFactsSchema } from "../local-ttft/contract.js";
// The group source is injected by the trusted Host, and V4 commands and persisted input use the same runtime validation.
export {
  botIdentitySchema,
  botTopicInputMessageSchema,
  botGroupInputSourceSchema,
  type BotGroupInputSource,
} from "../bots.js";
export {
  botTopicContextSchema,
  botTopicMessageSchema,
  type BotTopicHistoryBatch,
  type BotTopicMessage,
} from "../bots.js";
