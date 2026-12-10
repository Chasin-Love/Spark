import {
  SettingsScopeDeviceProvider,
  SettingsScopeBlockedNotice,
  resolveSettingsScopeBlock,
  useSettingsScope,
  useSettingsScopeForm,
} from "@/settings-scope/index.js";
/* eslint-disable max-lines -- The Hooks page aggregates the Scope, plugin projection, search and config write flows. */
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Plus } from "lucide-react";
import type { Hook, HookConfig, SparkInstalledPluginSummary, SparkPluginInfo } from "@spark/shared";
import type { IHooksService } from "@spark/services";
import { Button } from "@/components/ui/button.js";
import { toast } from "@/components/ui/toast.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useConfigWorkspaceServicesResolution as useWorkspaceServicesResolution } from "@/workspace-config-catalog/index.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { invalidateDeferredDraftSessionForRuntimeChange } from "@/lib/sparkDraftSkillInvalidation.js";
import { getHooksCacheKey, useHooksStore } from "@/store/hooksStore.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";
import { HookForm } from "./HookForm.js";
import { SettingsBreadcrumbReporter } from "@/settings/SettingsHeaderBreadcrumb.js";
import { SettingsSearchInput } from "@/settings/SettingsSearchInput.js";
import { SettingsResourceHeaderActions } from "@/settings/SettingsResourceHeaderActions.js";
import { getWorkspaceKey } from "@/lib/workspaceKey.js";
import { HooksList, type HookScope, type PluginHookRow } from "./HooksList.js";
import { useWorkspaceHookInlineTrust } from "./useWorkspaceHookInlineTrust.js";
import { useWorkspaceHookReviewStore } from "@/store/workspaceHookReviewStore.js";
import { PluginScopeMenu } from "@/settings/PluginScopeMenu.js";
import { PluginLoadingState, PluginSearchEmptyState } from "@/settings/PluginInstallEmptyState.js";
import {
  resolvePluginDisplayName,
  resolveUniquePluginListingByName,
} from "@/settings/pluginStoreListing.js";
import {
  shouldShowWorkspaceHookTrustNotice,
  WorkspaceHookTrustNotice,
} from "@/settings/WorkspaceHookTrustNotice.js";

interface HooksSectionProps {
  workspacePath?: string | null;
  workspaceIdentity?: string;
  /** The scope specified by the navigation intent (the project page scope key). */
  initialScopeKey?: string;
  /** The conversation cwd when going "to review" from a managed worktree task; applies only to the project corresponding to initialScopeKey. */
  reviewWorkspacePath?: string;
}

function isEditableHook(hook: Hook): boolean {
  // workspace-hook-trust: runtime discovery sends down an editable flag (a workspace Hook cannot directly change the config
  // on the runtime side), which is respected first; when the local Settings discovery path has no such flag it falls back to the old rule.
  return hook.editable ?? (!hook.location || hook.location.source === "forge");
}

// workspace-hook-trust: a row with editable=false and source=spark is a "read-only workspace Hook
// in an upstream/ancestor forge.json". They are not an external-format compatible import source, and stuffing them into Legacy would make the Import button
// necessarily fail (importHook rejects source=spark), and also violates the convention "read-only but Trustable one by one".
// Such rows should stay in the Installed group, with the Switch gated by the trust state, going through the inline Trust flow.
export function isReadOnlySparkHook(hook: Hook): boolean {
  return hook.editable === false && (hook.location?.source ?? "forge") === "forge";
}

function isInCompatibilitySection(hook: Hook): boolean {
  return !isEditableHook(hook) && !isReadOnlySparkHook(hook);
}

/**
 * workspace-hook-trust: resolve the scope switch target corresponding to the "latest review binding".
 * A pure function (shared by HooksSection and unit tests):
 * - take the latest binding by request.createdAt (a generation increment of the same runtime flow also
 *   refreshes createdAt, with the semantics "the most recently appearing review");
 * - identity matches the tab's scope key exactly first; only an old local binding with no identity falls back by
 *   workspacePath (consistent with the downgrade rule of matchesWorkspaceBinding);
 * - when no corresponding tab is found (the workspace is closed/unknown) return null - the caller must not switch there.
 */
export function resolveLatestReviewScopeTarget(
  bindings: Record<
    string,
    {
      request: { interactionId: string; createdAt: number; workspaceIdentity?: string };
      workspacePath: string;
    }
  >,
  workspaceTabs: readonly { workspacePath: string; workspaceIdentity?: string }[],
): { interactionId: string; scopeKey: string } | null {
  let latest: {
    interactionId: string;
    createdAt: number;
    workspaceIdentity?: string;
    workspacePath: string;
  } | null = null;
  for (const binding of Object.values(bindings)) {
    if (!latest || binding.request.createdAt > latest.createdAt) {
      latest = {
        interactionId: binding.request.interactionId,
        createdAt: binding.request.createdAt,
        workspaceIdentity: binding.request.workspaceIdentity,
        workspacePath: binding.workspacePath,
      };
    }
  }
  if (!latest) return null;
  // The key rule is consistent with getPluginWorkspaceKey (identity first, falling back to workspacePath),
  // and is inlined here instead of reused, to keep the helper from depending on the full WorkspaceTabState type and to ease unit testing.
  const scopeKeyOf = (tab: { workspacePath: string; workspaceIdentity?: string }) =>
    tab.workspaceIdentity?.trim() || tab.workspacePath;
  const identity = latest.workspaceIdentity?.trim();
  const tab = identity
    ? workspaceTabs.find((candidate) => scopeKeyOf(candidate) === identity)
    : workspaceTabs.find((candidate) => candidate.workspacePath === latest!.workspacePath);
  return tab ? { interactionId: latest.interactionId, scopeKey: scopeKeyOf(tab) } : null;
}

/**
 * The Hook read/write target is decided only by the selected Scope entry.
 * Bug root cause: when a local project (with no identity) was selected, `??` once fell back to the identity of the active chat workspace,
 * and when the active workspace was remote, the local path was paired with the remote identity and sent to the Source Server, where the remote `mkdir '/Users'` reported EACCES.
 * The User Scope uses the "User" anchor of the device selected in the Scope menu (a local project / the device home), and no longer follows the current workspace.
 */
export function resolveHookScopeTarget(
  selectedWorkspace: { workspacePath: string; workspaceIdentity?: string } | undefined,
  userTarget: { workspacePath: string } | null | undefined,
): { workspacePath: string | null | undefined; workspaceIdentity: string | undefined } {
  return selectedWorkspace
    ? {
        workspacePath: selectedWorkspace.workspacePath,
        workspaceIdentity: selectedWorkspace.workspaceIdentity,
      }
    : { workspacePath: userTarget?.workspacePath, workspaceIdentity: undefined };
}

export function buildPluginHookRows(
  plugins: readonly Pick<SparkPluginInfo, "enabled" | "hookDetails" | "id" | "name">[],
  installedPlugins: readonly Pick<SparkInstalledPluginSummary, "id" | "scope">[],
  scopeMetadataKnown: boolean,
): PluginHookRow[] {
  const scopeByPluginId = new Map(
    installedPlugins.map((plugin) => [plugin.id, plugin.scope] as const),
  );
  return plugins.flatMap((plugin) =>
    (plugin.hookDetails ?? []).map((detail) => ({
      detail,
      pluginEnabled: plugin.enabled,
      pluginId: plugin.id,
      pluginName: plugin.name,
      // When overview degrades, installedPlugins=[] means the scope is unknown, and it must not be forged as User.
      pluginScope: scopeMetadataKnown ? scopeByPluginId.get(plugin.id) : undefined,
    })),
  );
}

export function filterPluginHooksByScope(
  pluginHooks: readonly PluginHookRow[],
  scope: HookScope,
): PluginHookRow[] {
  const expectedScope = scope === "project" ? "workspace" : "user";
  // An unknown scope is kept in both Tabs and marked by the list, to avoid hiding a plugin Hook that really exists when degraded.
  return pluginHooks.filter(
    (hook) => hook.pluginScope === undefined || hook.pluginScope === expectedScope,
  );
}

export function HooksSection({
  workspacePath,
  workspaceIdentity,
  initialScopeKey,
  reviewWorkspacePath,
}: HooksSectionProps) {
  const { intl, locale } = useSparkIntl();
  const confirmDialog = useConfirmDialog();
  const hooksState = useHooksStore();
  const plugins = usePluginManagementStore((state) => state.plugins);
  const availablePlugins = usePluginManagementStore((state) => state.availablePlugins);
  const installedPlugins = usePluginManagementStore((state) => state.installedPlugins);
  const marketplaceAvailabilityKnown = usePluginManagementStore(
    (state) => state.marketplaceAvailabilityKnown,
  );
  const pluginsLoading = usePluginManagementStore((state) => state.loading);
  const pluginsError = usePluginManagementStore((state) => state.error);
  const initializePlugins = usePluginManagementStore((state) => state.initialize);
  const [query, setQuery] = useState("");
  // The single Scope state owner: by default selects the "User" of the device where the current workspace is; the remote "User" goes through source-settings.
  const scope = useSettingsScope({ workspacePath, workspaceIdentity, initialScopeKey });
  // A form belongs to the device that opened it (hook null means create); see useSettingsScopeForm for the root cause and the fix.
  const { form, openForm, closeForm } = useSettingsScopeForm<{ hook: Hook | null }>(scope);
  const editingHook = form?.hook ?? null;
  const selectedScopeKey = scope.selectedScopeKey;
  const setSelectedScopeKey = scope.setSelectedScopeKey;
  // ZP-20261110-06: a worktree task's Hook declarations come from the conversation cwd, and Settings used to discover only by project directory,
  // so after "Go to review" what was seen was the source repository's declaration (already trusted), and the one pending review in the worktree could not be trusted.
  // Here only the cwd brought by this navigation is saved; when the user manually switches scope it is dropped, returning to discovery by project directory.
  const [worktreeReview, setWorktreeReview] = useState(() =>
    initialScopeKey && reviewWorkspacePath
      ? { scopeKey: initialScopeKey, workspacePath: reviewWorkspacePath }
      : null,
  );
  const handleScopeKeyChange = useCallback(
    (scopeKey: string) => {
      setWorktreeReview(null);
      setSelectedScopeKey(scopeKey);
    },
    [setSelectedScopeKey],
  );
  const workspaceTabs = scope.deviceTargets;
  // The review auto-switch can point to an online project on any device (the project key is the same on the page and within the device).
  const allWorkspaceTargets = useMemo(
    () =>
      scope.groups.flatMap((group) =>
        group.options.flatMap((option) => (option.target ? [option.target] : [])),
      ),
    [scope.groups],
  );
  const deferredQuery = useDeferredValue(query);
  const selectedWorkspace =
    scope.resolution.status === "ready" && scope.resolution.kind === "workspace"
      ? scope.resolution.target
      : undefined;
  const userScope = scope.user.status === "ready" ? scope.user : null;
  const scopeBlocked = resolveSettingsScopeBlock(scope, !selectedWorkspace);
  const activeScope: HookScope = selectedWorkspace ? "project" : "user";
  const { workspacePath: targetWorkspacePath, workspaceIdentity: targetWorkspaceIdentity } =
    resolveHookScopeTarget(selectedWorkspace, userScope?.target);
  const targetWorkspaceKey = targetWorkspacePath
    ? getWorkspaceKey(targetWorkspacePath, targetWorkspaceIdentity)
    : null;
  // When discovering by worktree, identity is fixed to the project key: the Runtime's admission, review request and Settings rows
  // all use the project key (D23), and the Trust identity is normalized to the source repository by the service layer through the resolver by discovery path.
  const worktreeDiscoveryPath =
    selectedWorkspace && targetWorkspaceKey && worktreeReview?.scopeKey === selectedScopeKey
      ? worktreeReview.workspacePath
      : undefined;
  // CR-01: the store read/write share the discovery path, so config writes in review mode land in the worktree's config.json.
  // Review mode allows only trust; changing config requires manually switching scope, returning to read/write by project directory.
  const reviewOnly = Boolean(worktreeDiscoveryPath);
  const hooksTarget = worktreeDiscoveryPath
    ? { workspacePath: worktreeDiscoveryPath, workspaceIdentity: targetWorkspaceKey ?? undefined }
    : { workspacePath: targetWorkspacePath, workspaceIdentity: targetWorkspaceIdentity };
  const cacheAuthorityKey = selectedWorkspace ? undefined : userScope?.cacheAuthorityKey;
  const resolvedTargetServices = useWorkspaceServicesResolution(
    targetWorkspacePath,
    selectedWorkspace?.remoteSessionId,
    targetWorkspaceIdentity,
    selectedWorkspace?.remoteTarget,
    {
      unscopedServices: selectedWorkspace ? undefined : userScope?.unscopedServices,
      forceUnscoped: !selectedWorkspace,
    },
  );
  // When the device is offline or the remote attachment is not ready, pause all RPC (fail-closed), and do not borrow another Host's service.
  const targetServiceResolution = scopeBlocked
    ? { ...resolvedTargetServices, rpcReady: false }
    : resolvedTargetServices;
  // After the Scope switches to another remote workspace, the path has switched but the hooks/plugin services still come from
  // the currently active workspace. Here the service host and the target identity share one source, and no out-of-bounds RPC is sent while waiting for the connection.
  const { hooksService: targetHooksService, pluginManagementService } =
    targetServiceResolution.services;
  const hooksService = useMemo<IHooksService>(() => {
    if (activeScope !== "user") return targetHooksService;
    // Bug cause: the User scope needs a path as the RPC anchor (a local project or the device home), but that path is not a project.
    // Force the user-only contract, to avoid mistaking the anchor for a workspace and overwriting its .spark/config.json.
    return {
      loadHooks: (params) => targetHooksService.loadHooks({ ...params, scope: "user" }),
      saveHooks: (params) => targetHooksService.saveHooks({ ...params, scope: "user" }),
      ...(targetHooksService.grantWorkspaceHookTrust
        ? {
            grantWorkspaceHookTrust:
              targetHooksService.grantWorkspaceHookTrust.bind(targetHooksService),
          }
        : {}),
    };
  }, [activeScope, targetHooksService]);
  // workspace-hook-trust: the trust operation is bound to the currently selected workspace (in the multi-workspace scope scenario
  // the review binding may belong to another workspace, in which case switch the scope menu to the corresponding workspace).
  // hooksService must be passed the target resolution result: when the scope selects a remote workspace the context service points to
  // the host of the active tab, and an out-of-bounds RPC would hit the wrong host.
  const { trustActionAvailable, trustingHookId, trustHook } = useWorkspaceHookInlineTrust({
    workspacePath: targetWorkspacePath,
    workspaceIdentity: targetWorkspaceIdentity,
    authorityKey: cacheAuthorityKey,
    hooksService: targetServiceResolution.rpcReady ? hooksService : undefined,
    rpcReady: targetServiceResolution.rpcReady,
    ...(worktreeDiscoveryPath
      ? {
          hooksTarget: {
            workspacePath: worktreeDiscoveryPath,
            workspaceIdentity: hooksTarget.workspaceIdentity,
          },
        }
      : {}),
  });
  const reviewBindings = useWorkspaceHookReviewStore((state) => state.bindings);

  const editableHooks = useMemo(
    () =>
      hooksState.hooks
        .filter(
          (hook) =>
            (isEditableHook(hook) || isReadOnlySparkHook(hook)) &&
            (hook.location?.scope ?? "user") === activeScope,
        )
        .map((hook) => (reviewOnly ? { ...hook, editable: false } : hook)),
    [activeScope, hooksState.hooks, reviewOnly],
  );
  const compatibilityHooks = useMemo(
    () =>
      // Compatibility rows do not take part in Trust review, and their "Import" is also a config write, so it is not shown in review mode.
      reviewOnly
        ? []
        : hooksState.hooks.filter(
            (hook) =>
              isInCompatibilitySection(hook) && (hook.location?.scope ?? "user") === activeScope,
          ),
    [activeScope, hooksState.hooks, reviewOnly],
  );
  const pluginHooks = useMemo(
    () => buildPluginHookRows(plugins, installedPlugins, marketplaceAvailabilityKnown),
    [installedPlugins, marketplaceAvailabilityKnown, plugins],
  );
  const pluginListingById = useMemo(
    () => new Map(availablePlugins.map((plugin) => [plugin.id, plugin.listing])),
    [availablePlugins],
  );
  const scopedPluginHooks = useMemo(
    () =>
      filterPluginHooksByScope(pluginHooks, activeScope).map((hook) => ({
        ...hook,
        pluginIconItem: {
          name: hook.pluginName,
          listing: pluginListingById.get(hook.pluginId),
        },
      })),
    [activeScope, pluginHooks, pluginListingById],
  );
  const normalizedQuery = deferredQuery.trim().toLowerCase();
  const filteredEditableHooks = useMemo(
    () => editableHooks.filter((hook) => hookMatchesQuery(hook, normalizedQuery)),
    [editableHooks, normalizedQuery],
  );
  const filteredCompatibilityHooks = useMemo(
    () => compatibilityHooks.filter((hook) => hookMatchesQuery(hook, normalizedQuery)),
    [compatibilityHooks, normalizedQuery],
  );
  const filteredPluginHooks = useMemo(
    () =>
      scopedPluginHooks.filter((hook) =>
        [
          hook.pluginName,
          hook.detail.event,
          hook.detail.type,
          hook.detail.matcher,
          hook.detail.command,
          hook.detail.sourcePath,
        ].some((value) => value?.toLowerCase().includes(normalizedQuery)),
      ),
    [normalizedQuery, scopedPluginHooks],
  );

  useEffect(() => {
    if (!targetServiceResolution.rpcReady) return;
    void hooksState.initialize(
      hooksTarget.workspacePath ?? undefined,
      hooksTarget.workspaceIdentity,
      hooksService,
      cacheAuthorityKey,
    );
  }, [
    hooksService,
    cacheAuthorityKey,
    hooksState.initialize,
    hooksTarget.workspaceIdentity,
    hooksTarget.workspacePath,
    targetServiceResolution.rpcReady,
  ]);

  useEffect(() => {
    if (!targetWorkspacePath || !targetServiceResolution.rpcReady) return;
    void initializePlugins({
      workspacePath: targetWorkspacePath,
      workspaceIdentity: targetWorkspaceIdentity,
      authorityKey: cacheAuthorityKey,
      pluginService: pluginManagementService,
    });
  }, [
    initializePlugins,
    cacheAuthorityKey,
    pluginManagementService,
    targetServiceResolution.rpcReady,
    targetWorkspaceIdentity,
    targetWorkspacePath,
  ]);

  const handleRefresh = useCallback(async () => {
    if (!targetServiceResolution.rpcReady) return;
    await Promise.all([
      hooksState.initialize(
        hooksTarget.workspacePath ?? undefined,
        hooksTarget.workspaceIdentity,
        hooksService,
        cacheAuthorityKey,
      ),
      targetWorkspacePath
        ? initializePlugins({
            workspacePath: targetWorkspacePath,
            workspaceIdentity: targetWorkspaceIdentity,
            authorityKey: cacheAuthorityKey,
            pluginService: pluginManagementService,
          })
        : Promise.resolve(),
    ]);
  }, [
    hooksService,
    cacheAuthorityKey,
    hooksState.initialize,
    hooksTarget.workspaceIdentity,
    hooksTarget.workspacePath,
    initializePlugins,
    pluginManagementService,
    targetServiceResolution.rpcReady,
    targetWorkspaceIdentity,
    targetWorkspacePath,
  ]);

  // workspace-hook-trust (fix): when the conversation area initiates a review for workspace B, the scope menu
  // auto-switches to B once. Two hard constraints:
  // 1. Switch only when "a new interaction appears" - while B's review is still pending, the user manually switching to
  //    A/User is an active choice, and must not be pulled back continuously (otherwise the settings page would be locked on B while pending).
  // 2. The target workspace must still exist in workspaceTabs - when the binding points to a closed/disconnected
  //    workspace, switching there would only stay at Connecting, and would also form a ping-pong loop with the "reset invalid scope to user"
  //    effect above.
  const latestReviewScopeTarget = useMemo(
    () => resolveLatestReviewScopeTarget(reviewBindings, allWorkspaceTargets),
    [reviewBindings, allWorkspaceTargets],
  );
  const handledReviewInteractionRef = useRef<string | null>(null);
  useEffect(() => {
    // CR-02: after the settings page remounts on navigation the ref resets to zero, and old bindings of other projects would be treated as a new review and steal the scope,
    // invalidating the worktree review's cwd. No auto-switch during an explicit worktree review.
    // The interaction must also be registered when skipping: a manual switch clears worktreeReview and reruns this effect,
    // and an unregistered review would be treated as a new review, pulling the scope the user just chose back (CR second round).
    if (!latestReviewScopeTarget) return;
    if (handledReviewInteractionRef.current === latestReviewScopeTarget.interactionId) return;
    handledReviewInteractionRef.current = latestReviewScopeTarget.interactionId;
    if (worktreeReview) return;
    if (latestReviewScopeTarget.scopeKey !== selectedScopeKey) {
      setSelectedScopeKey(latestReviewScopeTarget.scopeKey);
    }
  }, [latestReviewScopeTarget, selectedScopeKey, worktreeReview]);

  const invalidateDraft = useCallback(
    async (reason: string) => {
      await invalidateDeferredDraftSessionForRuntimeChange({
        logScope: "hooks",
        reason,
        workspaceIdentity: targetWorkspaceIdentity,
        workspacePath: targetWorkspacePath,
      });
    },
    [targetWorkspaceIdentity, targetWorkspacePath],
  );

  const handleSaveHook = useCallback(
    async (config: HookConfig) => {
      try {
        if (editingHook) {
          await hooksState.updateHook(editingHook.id, config, hooksService);
          await invalidateDraft("hook-updated");
        } else {
          await hooksState.addHook(config, hooksService);
          await invalidateDraft("hook-added");
        }
        closeForm();
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error));
      }
    },
    [
      closeForm,
      editingHook,
      hooksService,
      hooksState.addHook,
      hooksState.updateHook,
      invalidateDraft,
    ],
  );
  const handleCreateHook = useCallback(() => {
    openForm({ hook: null });
  }, [openForm]);

  const handleDelete = useCallback(
    async (hook: Hook) => {
      const confirmed = await confirmDialog({
        confirmVariant: "destructive",
        title: intl.formatMessage({ id: "settings.hooks.delete" }),
        description: intl.formatMessage(
          { id: "settings.hooks.deleteDescription" },
          { event: hook.event },
        ),
        confirmLabel: intl.formatMessage({ id: "common.delete" }),
      });
      if (!confirmed) return;
      try {
        await hooksState.deleteHook(hook.id, hooksService);
        await invalidateDraft("hook-deleted");
        closeForm();
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error));
      }
    },
    [closeForm, confirmDialog, hooksService, hooksState.deleteHook, intl, invalidateDraft],
  );

  const handleToggle = useCallback(
    async (hook: Hook, enabled: boolean) => {
      try {
        await hooksState.toggleHook(hook.id, enabled, hooksService);
        await invalidateDraft(enabled ? "hook-enabled" : "hook-disabled");
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error));
      }
    },
    [hooksService, hooksState.toggleHook, invalidateDraft],
  );

  const handleImport = useCallback(
    async (hook: Hook) => {
      try {
        await hooksState.importHook(hook.id, hooksService);
        await invalidateDraft("hook-imported");
        toast(intl.formatMessage({ id: "settings.hooks.imported" }));
      } catch (error) {
        toast(error instanceof Error ? error.message : String(error));
      }
    },
    [hooksService, hooksState.importHook, intl, invalidateDraft],
  );

  if (form && targetServiceResolution.rpcReady) {
    return (
      <>
        <SettingsBreadcrumbReporter
          items={[
            {
              label: editingHook?.event ?? intl.formatMessage({ id: "settings.hooks.add" }),
            },
          ]}
          onSectionSelect={closeForm}
        />
        <SettingsScopeDeviceProvider
          device={scope.device}
          userAvailable={scope.user.status !== "unavailable"}
        >
          <HookForm
            hook={editingHook ?? undefined}
            workspaceAvailable={Boolean(targetWorkspacePath)}
            defaultStorageLevel={activeScope}
            selectedScopeKey={scope.toLocalScopeKey(selectedScopeKey)}
            workspaceTabs={workspaceTabs}
            onScopeKeyChange={(localKey) => handleScopeKeyChange(scope.toPageScopeKey(localKey))}
            onSave={handleSaveHook}
            onDelete={editingHook ? handleDelete : undefined}
            onCancel={closeForm}
            isEditing={Boolean(editingHook)}
          />
        </SettingsScopeDeviceProvider>
      </>
    );
  }

  const loading = hooksState.loading || pluginsLoading;
  const error = hooksState.error || pluginsError;
  const visibleCount =
    filteredEditableHooks.length + filteredCompatibilityHooks.length + filteredPluginHooks.length;
  const totalCount = editableHooks.length + compatibilityHooks.length + scopedPluginHooks.length;
  const hasSearchResultEmpty = Boolean(normalizedQuery) && visibleCount === 0;
  const showWorkspaceHookTrustNotice = shouldShowWorkspaceHookTrustNotice({
    hooks: editableHooks,
    loadedWorkspaceKey: hooksState.loadedWorkspaceKey,
    rpcReady: targetServiceResolution.rpcReady,
    // The same key rule as hooksStore: when discovering by worktree the key includes the discovery path.
    targetWorkspaceKey: hooksTarget.workspacePath
      ? getHooksCacheKey(
          hooksTarget.workspacePath,
          hooksTarget.workspaceIdentity,
          cacheAuthorityKey,
        )
      : null,
  });
  return (
    <div className="space-y-6" data-testid="hooks-settings-section">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <PluginScopeMenu
            align="start"
            groups={scope.groups}
            selectedScopeKey={selectedScopeKey}
            selectedDevice={scope.device}
            onScopeKeyChange={handleScopeKeyChange}
          />
          <div className="hidden h-4 w-px bg-border sm:block" aria-hidden="true" />
          <div
            data-independent-capability-count="true"
            className="flex h-7 items-center gap-1 px-3 text-ui-base font-medium text-foreground"
          >
            <span>{intl.formatMessage({ id: "settings.hooks.title" })}</span>
            <span className="text-ui-sm text-foreground-subtle">{visibleCount}</span>
          </div>
        </div>
        <SettingsSearchInput
          containerClassName="w-full sm:ml-auto sm:w-64"
          clearLabel={intl.formatMessage({ id: "settings.search.clear" })}
          value={query}
          onClear={() => setQuery("")}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={intl.formatMessage({
            id: "settings.hooks.searchPlaceholder",
          })}
        />
      </div>

      {showWorkspaceHookTrustNotice ? (
        <WorkspaceHookTrustNotice
          hooks={editableHooks}
          worktreeSourcePath={
            worktreeDiscoveryPath ? (targetWorkspacePath ?? undefined) : undefined
          }
        />
      ) : null}

      {targetServiceResolution.rpcReady && error ? (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-base text-destructive">
          {error}
        </div>
      ) : null}

      {scopeBlocked ? (
        <SettingsScopeBlockedNotice state={scopeBlocked} device={scope.device} />
      ) : !targetServiceResolution.rpcReady ? (
        <PluginLoadingState label={intl.formatMessage({ id: "common.connecting" })} />
      ) : loading && totalCount === 0 ? (
        <PluginLoadingState label={intl.formatMessage({ id: "common.loading" })} />
      ) : hasSearchResultEmpty ? (
        <PluginSearchEmptyState label={intl.formatMessage({ id: "settings.hooks.searchEmpty" })} />
      ) : (
        <HooksList
          compatibilityHooks={filteredCompatibilityHooks}
          editableHooks={filteredEditableHooks}
          operatingHookId={hooksState.operatingHookId}
          pluginHooks={filteredPluginHooks}
          showInstalledSection={!normalizedQuery}
          installedEmptyTitle={intl.formatMessage({
            id: "settings.plugin.hooks.emptyInstalledTitle",
          })}
          installedEmptyDescription={intl.formatMessage({
            id: "settings.plugin.hooks.emptyInstalledDescription",
          })}
          installedEmptyActions={
            reviewOnly ? null : (
              <Button type="button" variant="default" size="lg" onClick={handleCreateHook}>
                <Plus data-icon="inline-start" aria-hidden="true" />
                {intl.formatMessage({ id: "settings.hooks.add" })}
              </Button>
            )
          }
          installedAction={
            <SettingsResourceHeaderActions
              onRefresh={() => void handleRefresh()}
              onNew={reviewOnly ? undefined : handleCreateHook}
              newActionId="settings.hooks.add"
            />
          }
          formatPluginName={(name, pluginId) =>
            resolvePluginDisplayName(
              {
                name,
                listing:
                  (pluginId ? pluginListingById.get(pluginId) : undefined) ??
                  resolveUniquePluginListingByName(availablePlugins, name),
              },
              locale,
            )
          }
          onEdit={(target) => openForm({ hook: target })}
          onImport={handleImport}
          onTrust={trustHook}
          trustActionAvailable={trustActionAvailable}
          trustingHookId={trustingHookId}
          onToggle={handleToggle}
        />
      )}
    </div>
  );
}

function hookMatchesQuery(hook: Hook, normalizedQuery: string): boolean {
  if (!normalizedQuery) {
    return true;
  }
  return [
    hook.event,
    hook.type,
    hook.matcher,
    hook.command,
    ...(hook.args ?? []),
    hook.location?.directoryPath,
  ].some((value) => value?.toLowerCase().includes(normalizedQuery));
}
