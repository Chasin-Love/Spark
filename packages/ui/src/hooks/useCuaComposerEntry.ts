/**
 * Data orchestration for the CUA composer persistent entry button.
 *
 * It does only three things: gather three data sources, gate the permission query, and hand the result to a pure function for derivation.
 * All the decision rules live in lib/cuaComposerEntryState.ts, and no branch of them is copied here.
 */
import { useCallback, useEffect, useMemo, useRef } from "react";
import { isRemoteWorkspaceIdentity, SPARK_CUA_OFFICIAL_PLUGIN_ID } from "@spark/shared";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useServices } from "@/hooks/useServices.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { useCuaPermissionStatus } from "@/hooks/useCuaPermissionStatus.js";
import {
  resolveCuaComposerEntryView,
  type CuaComposerEntryView,
} from "@/lib/cuaComposerEntryState.js";
import {
  supportsLocalMacCuaPermissionOnboarding,
  supportsLocalWindowsCuaEntry,
} from "@/lib/cuaPlatform.js";
import { setPendingSettingsSectionIntent } from "@/lib/settingsNavigation.js";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";
import { useSparkSessionStore } from "@/store/sparkSessionStore.js";
import { getVisibleTaskMetas, getWorkspaceState } from "@/store/sparkSessionStoreSelectors.js";
import { useOptionalTabStore } from "@/store/TabStoreProvider.js";

/** Same basis as isRunningStatus of sparkSessionStoreTaskSlice. */
const RUNNING_TASK_STATUSES = new Set(["creating", "restoring", "streaming"]);

export interface UseCuaComposerEntryParams {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string | null;
  /** Mobile Web remote control shell; under the remote-control protection constraint the local CUA entry is not rendered. */
  isWebRemoteControl?: boolean;
  /** The v4 snapshot.control.canStop of the current composer, used as the low-latency authority for the running state. */
  currentSessionBusy?: boolean;
}

export interface CuaComposerEntryController {
  view: CuaComposerEntryView;
  /** Click the button; produces a side effect only when view.clickAction === "open-settings". */
  onActivate: () => void;
}

export function useCuaComposerEntry({
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
  isWebRemoteControl = false,
  currentSessionBusy = false,
}: UseCuaComposerEntryParams): CuaComposerEntryController {
  const platform = usePlatform();
  const services = useServices();
  const { settings } = useSettings();
  const openSettingsTab = useOptionalTabStore((state) => state.openSettingsTab);

  const macLocalDesktop = supportsLocalMacCuaPermissionOnboarding(platform);
  const windowsLocalDesktop = supportsLocalWindowsCuaEntry(platform);
  // Local workspace decision on the same basis as ComputerUseSection: CUA on a remote workspace would operate
  // the screen of the remote machine, which the product does not offer.
  const isLocalWorkspace =
    !isWebRemoteControl &&
    !remoteSessionId &&
    !(workspaceIdentity?.trim() && isRemoteWorkspaceIdentity(workspaceIdentity.trim()));

  // Hidden by default: shown only when false has been explicitly stored.
  // !== false is used instead of === true because when settings are not loaded (null) or an old user lacks the field, it should be treated as
  // hidden; if it defaulted to shown instead, new users would see the button flash and then disappear, and a permission query would run in the background for nothing.
  const hiddenBySettings = settings?.computerUseComposerEntryHidden !== false;

  const plugins = usePluginManagementStore((state) => state.plugins);
  const togglingPluginId = usePluginManagementStore((state) => state.togglingPluginId);
  const pluginStoreError = usePluginManagementStore((state) => state.error);
  // store.error is a field shared across the plugin surface (written on failures of marketplace/validate/load/any plugin setEnabled
  // failure). It maps to this button's error state only when the target of the failed operation is zcode-cua;
  // ownership is recorded by the store's lastFailedPluginId.
  const lastFailedPluginId = usePluginManagementStore((state) => state.lastFailedPluginId);
  const initializePlugins = usePluginManagementStore((state) => state.initialize);
  const cuaPlugin = plugins.find((plugin) => plugin.id === SPARK_CUA_OFFICIAL_PLUGIN_ID);
  const pluginEnabled = cuaPlugin?.enabled === true;

  const pluginManagementService = services.pluginManagementService;
  const platformSupported = (macLocalDesktop || windowsLocalDesktop) && isLocalWorkspace;
  // The plugin list is a required input of the button state. The store is a global singleton and initialize does in-flight dedup by workspaceKey
  // plus cache reuse, so sharing the same initialization path with the settings page does not amplify plugins/list requests.
  const initializedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!platformSupported || hiddenBySettings || !workspacePath || !pluginManagementService) {
      return;
    }
    const key = `${workspacePath}\0${workspaceIdentity ?? ""}`;
    if (initializedKeyRef.current === key) return;
    initializedKeyRef.current = key;
    void initializePlugins({
      workspacePath,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
      pluginService: pluginManagementService,
    });
  }, [
    hiddenBySettings,
    initializePlugins,
    platformSupported,
    pluginManagementService,
    workspaceIdentity,
    workspacePath,
  ]);

  // The composer entry does not carry status display (no color dot, always jumps to settings), so it **no longer queries permissions at all**: a permission query
  // starts the Helper on demand (the getStatus launch chain), and querying on mount would amount to "opening the app starts the Helper", against the lazy
  // start semantics. Even adding a gate of "button visible + mac + plugin enabled" does not change this: the user enabling the plugin does not
  // mean they want to pay the Helper start cost right now. The permission truth is read in only two places: the settings page (queried when opened) and the explicit authorization flow.
  // permissionStatus is always null; resolveUiState puts null into the neutral idle state (not error).
  const { status: permissionStatus } = useCuaPermissionStatus(null, workspaceIdentity);

  // The session-busy decision granularity is the workspace: switching a plugin changes the tool set of all sessions
  // in that workspace and invalidates the prompt cache, and the affected scope must match the disabled scope, so it cannot look only at the current task.
  // Reuse the identity→path fallback of getWorkspaceState, to avoid rewriting a copy of the workspaceKey rules here.
  const workspaceSessionBusy = useSparkSessionStore((state) => {
    const workspaceState = getWorkspaceState(state, workspacePath, workspaceIdentity);
    const runtimeBusy = Object.values(workspaceState.taskRuntimeByTaskId ?? {}).some(
      (runtime) =>
        RUNNING_TASK_STATUSES.has(runtime.status) || Boolean(runtime.activeInputId?.trim()),
    );
    if (runtimeBusy) return true;
    // Root cause: when the V4 snapshot has entered a stoppable model turn, the workspace runtime projection may briefly
    // go back to ready, while the task index still authoritatively records persist status=running. Looking only at runtime would keep
    // the CUA entry clickable during real execution. Merge the two existing fact sources, and either one running locks it.
    return getVisibleTaskMetas(workspaceState).some((task) => task.status === "running");
  });
  // The current pane's snapshot.control.canStop arrives earlier than the workspace projection; OR-ing the two
  // both locks this composer immediately and keeps the shared lock for other composers in the same workspace.
  const sessionBusy = currentSessionBusy || workspaceSessionBusy;

  const view = useMemo(
    () =>
      resolveCuaComposerEntryView({
        macLocalDesktop: macLocalDesktop && isLocalWorkspace,
        windowsLocalDesktop: windowsLocalDesktop && isLocalWorkspace,
        hiddenBySettings,
        permissionServiceAvailable: Boolean(services.cuaPermissionService),
        pluginEnabled,
        pluginToggling: togglingPluginId === SPARK_CUA_OFFICIAL_PLUGIN_ID,
        pluginError:
          Boolean(pluginStoreError) && lastFailedPluginId === SPARK_CUA_OFFICIAL_PLUGIN_ID,
        permissionStatus: permissionStatus ?? null,
        sessionBusy,
      }),
    [
      cuaPlugin,
      hiddenBySettings,
      lastFailedPluginId,
      isLocalWorkspace,
      macLocalDesktop,
      permissionStatus,
      pluginEnabled,
      pluginStoreError,
      sessionBusy,
      services.cuaPermissionService,
      togglingPluginId,
      windowsLocalDesktop,
    ],
  );

  const onActivate = useCallback(() => {
    if (!view.visible || view.clickAction !== "open-settings") return;
    setPendingSettingsSectionIntent("computerUse");
    openSettingsTab();
  }, [openSettingsTab, view]);

  return { view, onActivate };
}
