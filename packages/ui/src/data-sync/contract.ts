import type {
  IDeviceSyncStateService,
  IServiceAccessor,
  ProviderSettingsView,
} from "@spark/services";
import type {
  DataSyncWorkspaceMapping,
  DeviceSyncResult,
  ProviderProvisioningLaneStatus,
  RemoteTarget,
  SourceServerWorkspaceHistoryEntry,
} from "@spark/shared";
import type { WorkspaceTabState } from "@/store/tabStore.js";

/** The data-sync categories currently wired in; a new category is added here after registering its adapter in categories.ts. */
export type DataSyncCategoryId = "skills" | "plugins" | "subagents" | "mcp" | "commands" | "hooks";

/** Device display info shared by the dialog top and the device row (from the Source Server management snapshot). */
export interface DataSyncDeviceSummary {
  sourceServerId: string;
  name: string;
  /** "Transport · target address", e.g. `SSH · dev@host:22`. */
  description: string;
  /** The transport, used for the plugin sync telemetry's remote_kind; taken from the same display input as description. */
  remoteKind?: RemoteTarget["kind"];
}

export interface DataSyncDialogProps {
  open: boolean;
  /** Minimizing hides only the modal content, keeping the push owner. */
  minimized?: boolean;
  onMinimizedChange?(minimized: boolean): void;
  device: DataSyncDeviceSummary;
  /** Whether the device is online in the management snapshot; when offline the dialog does not close, only operations are disabled. */
  online: boolean;
  /** This machine's base services (source). */
  sourceServices: IServiceAccessor | undefined;
  /** The device's source-settings attachment services (target); a generation change means a new generation. */
  targetServices: IServiceAccessor | undefined;
  workspaceHistory?: readonly SourceServerWorkspaceHistoryEntry[];
  /** The category to land on when opened; when not passed it stays on the overview. Old entries pass the selected item. */
  initialCategory?: DataSyncCategoryId;
  /**
   * Passed by entries with project context (connection wizard, Header, sidebar project menu); MCP comparison and push rewrite the workspace by it.
   * Settings page entries do not pass it, and only do home rewriting.
   */
  workspace?: DataSyncWorkspaceMapping;
  /** After a push, refresh the runtime state of projects already open on that device (skill list, draft sessions). */
  workspaceTabs?: readonly WorkspaceTabState[];
  onOpenChange(open: boolean): void;
  /** Called after each push (a single category or push all) ends, for the caller to write the device sync state. */
  onPushFinished(result: DeviceSyncResult): void | Promise<void>;
}

/** The intent of an in-window sync entry; when a dialog already exists it restores that instance, without replacing its device. */
export interface DataSyncDialogRequest {
  sourceServerId: string;
  category?: DataSyncCategoryId;
  workspace?: DataSyncWorkspaceMapping;
  workspaceHistory?: readonly SourceServerWorkspaceHistoryEntry[];
}

export type {
  DataSyncWorkspaceMapping,
  DeviceSyncResult,
  IDeviceSyncStateService,
  IServiceAccessor,
};
export type { ProviderProvisioningLaneStatus, ProviderSettingsView };
