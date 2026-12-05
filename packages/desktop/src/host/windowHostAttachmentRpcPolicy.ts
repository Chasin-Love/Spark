import { ProxyChannel, type IDisposable, type IChannelServer } from "@spark/rpc";
import {
  ServiceCollection,
  type ITerminalService,
  IProjectService,
  IRemoteProjectService,
  IBroadcastService,
  IWindowProjectService,
  IWindowRemoteProjectService,
  IWindowProjectChangesService,
  IMcpSyncService,
  IFeedbackService,
  IGenUiService,
  IHighspeedCardService,
  createWindowProjectChangesService,
  type ServiceExposurePolicy,
  type SparkAgentV4ClientMode,
} from "@spark/services";
import { ServiceChannels } from "@spark/shared";

const WEB_REMOTE_REPLAYABLE_ALLOWED_CHANNELS = new Set<string>([
  ServiceChannels.File,
  ServiceChannels.MediaPreview,
  ServiceChannels.System,
  // Phone terminals were previously blocked by the allowlist before the service call and timed out; a paired attachment reuses the original terminal service.
  ServiceChannels.Terminal,
  ServiceChannels.Git,
  ServiceChannels.GitCheckpoint,
  ServiceChannels.Setting,
  // Onboarding records and settings belong to the same attachment owner; when a pass-through is missed, phone calls time out and the fallback settings check misfires the onboarding prompt.
  ServiceChannels.OnboardingRecord,
  ServiceChannels.Credential,
  ServiceChannels.CuaPermission,
  ServiceChannels.CuaPipSession,
  ServiceChannels.Broadcast,
  ServiceChannels.SparkTask,
  ServiceChannels.WindowController,
  ServiceChannels.SparkAgent,
  ServiceChannels.SparkSession,
  ServiceChannels.Project,
  ServiceChannels.TaskGroups,
  ServiceChannels.RemoteProjects,
  ServiceChannels.WindowProject,
  ServiceChannels.WindowRemoteProjects,
  ServiceChannels.WindowProjectChanges,
  // ConversationShare is wrapped by scopeConversationShareServiceForAttachment per clientMode: phones keep only
  // getCapabilities/getPreview read-only pass-through; publish/import/continuation are uniformly feature_disabled.
  ServiceChannels.ConversationShare,
  ServiceChannels.FileWatcher,
  ServiceChannels.OAuth,
  ServiceChannels.ProviderSettings,
  ServiceChannels.ModelSelection,
  // ProviderProvisioningTarget carries cross-Environment credential writes, so only trusted Desktop Hosts may call it; it never enters the phone allowlist.
  ServiceChannels.SourceServerWorkspace,
  ServiceChannels.UsageStats,
  ServiceChannels.CodingPlanSubscription,
  ServiceChannels.ClientScenes,
  // Phones were previously blocked by the allowlist, so plugin recommendations and draft model migration rules could not read the public config.
  // The service returns only trimmed public fields, the JWT stays injected by the desktop Host, and phones never touch credentials.
  ServiceChannels.ClientConfig,
  ServiceChannels.Skills,
  // Phones have no sync UI, and hiding it only at the UI layer cannot stop writes: the import method stays callable at the RPC layer.
  // So SkillSync, PluginSync, and any sync channel added later never enter the phone allowlist.
  // McpSync is the exception: the channel mixes config methods used by the phone MCP settings page, so it passes per method; see scopeMcpSyncServiceForMobile.
  ServiceChannels.McpSync,
  ServiceChannels.Plugins,
  ServiceChannels.PluginManagement,
  ServiceChannels.Subagents,
  ServiceChannels.Commands,
  ServiceChannels.Hooks,
  ServiceChannels.Memory,
  ServiceChannels.OutputStyle,
  ServiceChannels.SettingsSync,
  ServiceChannels.Bots,
  ServiceChannels.Feedback,
  ServiceChannels.PromptAttachmentTransfer,
  ServiceChannels.OffPeakTask,
]);

const WEB_REMOTE_REPLAYABLE_EXPOSURE_POLICY: ServiceExposurePolicy = {
  allowedChannels: WEB_REMOTE_REPLAYABLE_ALLOWED_CHANNELS,
};

export function resolveWindowHostServiceExposurePolicy(
  clientMode: SparkAgentV4ClientMode,
): ServiceExposurePolicy | undefined {
  // The Host exposes only explicitly allowed channels to phones, so a newly registered high-privilege service never opens automatically.
  // mobile must use an explicit allowlist so unreviewed channels fail closed by default; desktop keeps the full service surface.
  return clientMode === "web-remote-replayable" ? WEB_REMOTE_REPLAYABLE_EXPOSURE_POLICY : undefined;
}

// Config methods used by the phone MCP settings page (status list, remote workspace MCP catalog read/write); everything else is a sync method.
const MOBILE_MCP_SYNC_ALLOWED_METHODS = new Set<string>([
  "loadMcpFromUserDirectory",
  "saveMcpToUserDirectory",
  "listWorkspaceMcpServerStatuses",
  // What is trusted is a settings command to the same target Host; desktop-only batch sync methods are not opened.
  "setWorkspaceMcpTrust",
] satisfies ReadonlyArray<keyof IMcpSyncService>);

function scopeMcpSyncServiceForMobile(service: IMcpSyncService): IMcpSyncService {
  const rejectMobileSync = async (): Promise<never> => {
    throw Object.assign(new Error("Remote sync is only available from Desktop"), {
      kind: "feature_disabled" as const,
    });
  };
  // Use an allowlist instead of enumerating sync methods one by one: methods McpSync adds later are rejected on phones by default.
  return new Proxy({} as IMcpSyncService, {
    get: (_target, key) => {
      // Non-string keys, thenable probes, and on* event keys are not disguised as methods, avoiding being treated as Promises or event subscriptions.
      if (typeof key !== "string" || key === "then" || /^on[A-Z]/.test(key)) return undefined;
      if (!MOBILE_MCP_SYNC_ALLOWED_METHODS.has(key)) return rejectMobileSync;
      const method = service[key as keyof IMcpSyncService] as (...args: unknown[]) => unknown;
      return (...args: unknown[]) => method.apply(service, args);
    },
  });
}

function resolveAttachmentOverrides(
  services: ServiceCollection,
  clientMode: SparkAgentV4ClientMode,
  overrides: ReadonlyMap<string, unknown> | undefined,
): ReadonlyMap<string, unknown> | undefined {
  if (clientMode !== "web-remote-replayable") return overrides;
  const mcpSync =
    (overrides?.get(IMcpSyncService.channelName) as IMcpSyncService | undefined) ??
    services.getOptional(IMcpSyncService);
  if (!mcpSync) return overrides;
  const scoped = new Map(overrides);
  if (mcpSync) scoped.set(IMcpSyncService.channelName, scopeMcpSyncServiceForMobile(mcpSync));
  return scoped;
}

export function exposeWindowHostAttachmentServices(params: {
  server: IChannelServer;
  services: ServiceCollection;
  clientMode: SparkAgentV4ClientMode;
  overrides?: ReadonlyMap<string, unknown>;
  attachmentScope?: { kind: "local" | "remote" | "source-settings" };
  windowServices?: ServiceCollection;
  /** The phone window directory and project channel also layer realtime interaction, so lists under a remote scope do not miss "pending". */
  decorateWindowProjectService?: (service: IProjectService) => IProjectService;
}): void {
  if (params.clientMode === "web-remote-replayable" && params.attachmentScope?.kind === "remote") {
    if (!params.windowServices) throw new Error("window-project-directory.unavailable");
    // The original project belongs to the Source; replacing it would break in-workspace calls like mentions; the window directory uses a separate full channel set.
    // Acquire all required services first; when one is missing, publish no partial channel set and do not modify the shared remote ServiceCollection.
    const directory = new ServiceCollection()
      .register(
        IWindowProjectService,
        (params.decorateWindowProjectService ?? ((service: IProjectService) => service))(
          params.windowServices.get(IProjectService),
        ),
      )
      .register(IWindowRemoteProjectService, params.windowServices.get(IRemoteProjectService))
      .register(
        IWindowProjectChangesService,
        createWindowProjectChangesService(params.windowServices.get(IBroadcastService)),
      );
    directory.exposeOnChannelServer(
      params.server,
      undefined,
      resolveWindowHostServiceExposurePolicy(params.clientMode),
    );
  }
  params.services.exposeOnChannelServer(
    params.server,
    resolveAttachmentOverrides(params.services, params.clientMode, params.overrides),
    {
      ...resolveWindowHostServiceExposurePolicy(params.clientMode),
      // Only the local desktop MessagePort has recovery permission; remote, phone, and unknown scopes are all denied by default.
      ...(params.clientMode === "desktop-continuous" && params.attachmentScope?.kind === "local"
        ? { credentialStoreRecovery: "local-desktop" as const }
        : {}),
    },
  );
  if (params.clientMode === "web-remote-replayable") {
    if (params.attachmentScope?.kind === "local") {
      const highspeed = params.services.getOptional(IHighspeedCardService);
      if (highspeed) {
        // Why: phones did not publish the Highspeed channel, so after a card-read timeout no standalone retrieval entry could be shown.
        // Publish existing methods only for trusted local attachments; the service surface is not widened for remote or unknown scopes.
        // getCurrentOwnerKey returns only an anonymous ownership hash; without it the shared SessionPane cannot get ownership,
        // healthy never queries without an ownerKey, and phone-side acceleration statistics would disappear.
        params.server.registerChannel(
          IHighspeedCardService.channelName,
          ProxyChannel.fromService({
            getSnapshot: highspeed.getSnapshot.bind(highspeed),
            prepareTurn: highspeed.prepareTurn.bind(highspeed),
            invalidateCard: highspeed.invalidateCard.bind(highspeed),
            getCurrentOwnerKey: highspeed.getCurrentOwnerKey.bind(highspeed),
            healthy: highspeed.healthy.bind(highspeed),
          } satisfies IHighspeedCardService),
        );
      }
    }
    const controllerServices =
      params.attachmentScope?.kind === "remote" ? params.windowServices! : params.services;
    if (params.attachmentScope?.kind === "remote") {
      // The Source collection does not own the feedback service; after switching to remote, a phone must still reuse the controller-side account, device, and diagnostic logs.
      params.server.registerChannel(
        IFeedbackService.channelName,
        ProxyChannel.fromService(controllerServices.get(IFeedbackService)),
      );
    }
    const genUi = controllerServices.getOptional(IGenUiService);
    if (genUi) {
      // Before sending, listState used to wait out a fixed timeout because the whole channel was rejected. Publish only the controller side's read-only context interface,
      // without opening the sandbox, file reads, or state writes of the full Gen UI service to phones.
      params.server.registerChannel(
        IGenUiService.channelName,
        ProxyChannel.fromService({ listState: genUi.listState.bind(genUi) }),
      );
    }
  }
}

/** A phone terminal belongs to the page owner, not to an RPC attachment that rotates with navigation. */
export function createWindowHostTerminalOwners(onCleanupError: (error: unknown) => void) {
  let current:
    | { id: string; scopes: Map<string, ReturnType<typeof createTerminalScope>> }
    | undefined;
  return {
    setOwner(id: string | null): void {
      if (current?.id === id) return;
      const previous = current;
      current = id === null ? undefined : { id, scopes: new Map() };
      // Revoke the old owner first, then reclaim asynchronously; neither the old attachment nor a late create may resurrect it.
      for (const scope of previous?.scopes.values() ?? []) scope.dispose();
    },
    bind(ownerId: string, scopeKey: string, base: ITerminalService): ITerminalService {
      if (current?.id !== ownerId) throw new Error("Terminal owner has ended");
      let scope = current.scopes.get(scopeKey);
      if (!scope) {
        scope = createTerminalScope(base, onCleanupError);
        current.scopes.set(scopeKey, scope);
      }
      return scope.service;
    },
  };
}

/** Old clients without a page owner reclaim by attachment, so no more ownerless PTYs are produced. */
export function createTerminalScope(
  base: ITerminalService,
  onCleanupError: (error: unknown) => void,
) {
  let active = true;
  const terminals = new Map<string, IDisposable>();
  function assertActive(id?: string): void {
    if (!active || (id !== undefined && !terminals.has(id))) {
      throw new Error("Terminal owner has ended or does not own this terminal");
    }
  }
  const release = async (id: string) => {
    await base.dispose({ id });
    terminals.get(id)?.dispose();
    terminals.delete(id);
  };
  const service: ITerminalService = {
    async create(params) {
      assertActive();
      const result = await base.create(params);
      // create crosses RPC/load awaits; when the owner has already ended, the returned real PTY must be reclaimed, not just the response dropped.
      if (!active) {
        await base.dispose({ id: result.id });
        throw new Error("Terminal owner has ended");
      }
      const subscription = base.onDynamicExit(result.id)(() => {
        terminals.get(result.id)?.dispose();
        terminals.delete(result.id);
      });
      terminals.set(result.id, subscription);
      return result;
    },
    async write(params) {
      assertActive(params.id);
      await base.write(params);
    },
    async resize(params) {
      assertActive(params.id);
      await base.resize(params);
    },
    async dispose({ id }) {
      if (!active || !terminals.has(id)) return;
      await release(id);
    },
    async listTerminalIdsUnderPath(params) {
      assertActive();
      // An attachment can only see terminals it created itself; queries must not enumerate other owners' terminals on the Host.
      return (await base.listTerminalIdsUnderPath(params)).filter((id) => terminals.has(id));
    },
    onDynamicData(id) {
      assertActive(id);
      return base.onDynamicData(id);
    },
    onDynamicExit(id) {
      assertActive(id);
      return base.onDynamicExit(id);
    },
  };
  return {
    service,
    dispose(): void {
      if (!active) return;
      active = false;
      for (const [id, subscription] of terminals) {
        subscription.dispose();
        void release(id).catch(onCleanupError);
      }
    },
  };
}
