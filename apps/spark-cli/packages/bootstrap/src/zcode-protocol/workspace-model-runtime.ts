/* eslint-disable max-lines -- the workspace model protocol and compatibility request handling are still concentrated in this file. */
import { createInMemorySessionEventStore } from "@spark/adapters/storage";
import type { ModelSelection } from "@spark/contracts";
import {
  SPARK_REPLY_LANGUAGE_REQUEST_TIMEOUT_MS,
  zcodeProtocolMethods,
  sparkProviderTestModelConnectivityParamsSchema,
  sparkSessionReadReplyLanguageResultSchema,
  sparkWorkspaceReadPresentationParamsSchema,
  type SparkWorkspaceRef,
} from "@spark/shared";
import type { SparkApp, SparkAppOptions } from "../app/types.js";
import { listProtocolSlashCommands } from "./slash-commands.js";
import {
  parseParams,
  protocolTraceFromTraceContext,
  type ZCodeProtocolAgentServerContext,
  type ZCodeProtocolSessionRecord,
} from "./server-types.js";
import { createProviderRuntimeHeadersPort } from "./provider-runtime-headers.js";
import { offPeakLifecycleNotificationSchema } from "@spark/shared";
import { V4_NOTIFICATIONS } from "@spark/shared/zcode-protocol-v4";

export async function readWorkspacePresentation(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
) {
  const params = parseParams(sparkWorkspaceReadPresentationParamsSchema, rawParams);
  return {
    workspace: params.workspace,
    mode: "build" as const,
    slashCommands: await listProtocolSlashCommands({
      // The gray gate is a Host-judged workspace-level fact; directory assembly reads the process cache.
      dynamicWorkflowEnabled: context.appRuntimePreferences.dynamicWorkflowEnabled,
      env: context.deps.env,
      logger: context.logger,
      pluginPreparation: context.deps?.pluginPreparation,
      pluginDiscovery: context.deps?.pluginDiscovery,
      workspaceIdentity: params.workspace.workspaceIdentity,
      remoteSessionId: params.workspace.remoteSessionId,
      workingDirectory: params.workspace.workspacePath,
    }),
  };
}

export async function testProviderModelConnectivity(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
  abortSignal?: AbortSignal,
) {
  const params = parseParams(sparkProviderTestModelConnectivityParamsSchema, rawParams);
  // The old Personal Config cross-process watcher could permanently miss atomic write events; a connection test that did not
  // refresh proactively would keep querying the old Registry. Here the formal Registry refresh is reused, no config fact created on a bypass.
  await context.deps.refreshProviderRegistry?.("provider-connectivity");
  const active = Array.from(context.sessions.values()).find(
    (record) => record.workspace.workspaceKey === params.workspace.workspaceKey,
  );
  const app =
    active?.app ??
    (await createWorkspaceSparkApp(context, params.workspace, {
      env: context.deps.env,
      eventStore: createInMemorySessionEventStore(),
      runtimeConfig: { workingDirectory: params.workspace.workspacePath },
      sessionStore: context.deps.sessionStore,
      version: context.deps.version,
    }));
  try {
    await app.testModelConnectivity(
      { selection: params.selection as ModelSelection },
      { abortSignal },
    );
    return { success: true as const };
  } finally {
    if (!active) await app.close?.();
  }
}

export async function createWorkspaceSparkApp(
  context: ZCodeProtocolAgentServerContext,
  workspace: SparkWorkspaceRef,
  options: Omit<SparkAppOptions, "providerRegistry">,
): Promise<SparkApp> {
  const providerRuntimeHeadersPort =
    options.providerRuntimeHeadersPort ?? createProviderRuntimeHeadersPort(context, workspace);
  const readReplyLanguage = options.readReplyLanguage ?? createReplyLanguageReader(context);
  return context.deps.createSparkApp({
    ...options,
    // Outward fields like Hook Trust use the key of the workspace the session belongs to; a managed-worktree session = the project key.
    workspaceKey: workspace.workspaceKey,
    onOffPeakLifecycleEvent: (event) =>
      context.notify({
        method: V4_NOTIFICATIONS.offPeakLifecycle,
        params: offPeakLifecycleNotificationSchema.parse(event),
      }),
    includeVisualize: true,
    platform: context.deps.platform,
    providerRuntimeHeadersPort,
    readReplyLanguage,
    runtimeConfig: {
      ...options.runtimeConfig,
      // createSparkApp normalizes workingDirectory into the execution cwd. Injecting the protocol-entry
      // workspacePath separately into the runtime lets session persistence keep the path representation of the local workspaceKey.
      workspacePath: workspace.workspacePath,
      // A remote session is the second isolation boundary of shared-host CUA: passing only workspacePath/identity is not enough,
      // or different attachments of the same remote workspace would reuse Accessibility frame/action state.
      // In this helper rather than at each call site, so both session-creation paths get the same isolation key.
      ...(workspace.remoteSessionId ? { remoteSessionId: workspace.remoteSessionId } : {}),
      ...(workspace.workspaceIdentity
        ? {
            memory: {
              ...options.runtimeConfig?.memory,
              workspaceIdentity: workspace.workspaceIdentity,
            },
          }
        : {}),
      // The Electron/Protocol main session never enabled model streaming explicitly the way CLI/TUI does,
      // so the main turn fell back to non-streaming generateText requests, failing JSON-parse on compatibility endpoints returning SSE.
      modelStreaming: options.runtimeConfig?.modelStreaming ?? "on",
    },
  });
}

export function hasSessionModelProvider(
  _context: ZCodeProtocolAgentServerContext,
  record: Pick<ZCodeProtocolSessionRecord, "app" | "workspace">,
  providerId: string,
): boolean {
  return record.app.listModels().some((model) => model.ref.providerId === providerId);
}

export function resolveSessionModelContextWindow(
  _context: ZCodeProtocolAgentServerContext,
  record: Pick<ZCodeProtocolSessionRecord, "app" | "workspace" | "restoredModelSelection">,
): number | undefined {
  // A missing tier leaves restore choice unbound to a Runtime for now, but model identity can still read capacity read-only; 200k must not be forged.
  const selection = record.app.runtime.getSessionModelSelection() ?? record.restoredModelSelection;
  const value = selection && record.app.getModelOption?.(selection)?.contextWindow;
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * The standalone reverse request for reply language (docs/i18n/agent-reply-language.md): the Host answers synchronously from memory;
 * a dedicated method with a short timeout keeps this reads cost bounded, unaffected by other reverse requests queueing.
 * Transport only: failures throw verbatim, and core uniformly skips this announcement.
 */
function createReplyLanguageReader(
  context: ZCodeProtocolAgentServerContext,
): NonNullable<SparkAppOptions["readReplyLanguage"]> {
  return async ({ sessionId, signal, traceContext }) => {
    const result = await context.requestClient(
      zcodeProtocolMethods.sessionReadReplyLanguage,
      { sessionId },
      sparkSessionReadReplyLanguageResultSchema,
      {
        signal,
        trace: protocolTraceFromTraceContext(traceContext),
        timeoutMs: SPARK_REPLY_LANGUAGE_REQUEST_TIMEOUT_MS,
      },
    );
    return result.language;
  };
}
