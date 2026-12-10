/**
 * settings-scope contract: the settings page Scope menu is grouped by device (docs/remote/data-sync.md "Scope menu grouped by device").
 * Scope key: `"user"` = the local "User"; `source-user:<sourceServerId>` = the remote device's "User"; the rest are project keys.
 */
import type { IServiceAccessor } from "@spark/services";
import type { ConfigWorkspaceTarget } from "@/workspace-config-catalog/index.js";

export type { ConfigWorkspaceTarget, IServiceAccessor };

/** A device projected from the management snapshot: both name and online state are taken only from the local Source device records. */
export interface SettingsScopeDeviceState {
  sourceServerId: string;
  name: string;
  online: boolean;
}

export type SettingsScopeDevice =
  | { kind: "local" }
  | {
      kind: "remote";
      /** Group id: sourceServerId for a Source device, hostId for other remotes (old format / Direct URL). */
      id: string;
      sourceServerId: string | null;
      name: string | null;
    };

export interface SettingsScopeOption {
  key: string;
  kind: "user" | "workspace";
  target?: ConfigWorkspaceTarget;
}

export interface SettingsScopeGroup {
  device: SettingsScopeDevice;
  options: SettingsScopeOption[];
}

export interface SettingsScopeContext {
  targets: readonly ConfigWorkspaceTarget[];
  devices: readonly SettingsScopeDeviceState[];
  /** Only platforms that can request a source-settings attachment (desktop) provide the remote "User". */
  remoteUserAvailable: boolean;
}

export type SettingsScopeResolution =
  | {
      status: "ready";
      key: string;
      kind: "user";
      device: SettingsScopeDevice;
    }
  | {
      status: "ready";
      key: string;
      kind: "workspace";
      device: SettingsScopeDevice;
      target: ConfigWorkspaceTarget;
    }
  /** The selected device is offline: reads and writes on this page always fail with a hint, do not fall back to this machine, and do not show an old snapshot. */
  | { status: "offline"; key: string; device: Extract<SettingsScopeDevice, { kind: "remote" }> }
  /** The selected project is closed (the device is still online or is this machine): fall back to the same device's "User". */
  | { status: "missing"; key: string; fallbackKey: string };

/** The "User" target of the selected device: when ready, the section uses this set of services and the anchor path to read and write that device's user-level config. */
export type SettingsUserScope =
  | {
      status: "ready";
      target: ConfigWorkspaceTarget;
      /** Explicit services: base services for local, and that device's source-settings attachment for remote. */
      unscopedServices: IServiceAccessor;
      /** The renderer cache authority for the remote "User"; local keeps the existing project cache key (undefined). */
      cacheAuthorityKey?: string;
    }
  /** The attachment or home directory is not ready yet. */
  | { status: "connecting" }
  /** The device is offline or cannot be reached: fail-closed, no service is provided. */
  | { status: "offline" }
  /** This device has no "User" (an old-format remote, Direct URL, or a platform that cannot request a source-settings attachment). */
  | { status: "unavailable" };

export interface SettingsScopeState {
  groups: SettingsScopeGroup[];
  selectedScopeKey: string;
  setSelectedScopeKey(key: string): void;
  resolution: SettingsScopeResolution;
  /** The device the selected item is on; the form menu lists only this device. */
  device: SettingsScopeDevice;
  /** The projects selectable on the selected device (used by the form menu and by project resolution within sections). */
  deviceTargets: ConfigWorkspaceTarget[];
  /** The "User" target of the selected device (also provided when a project is selected, so the form can switch back to the same device's "User"). */
  user: SettingsUserScope;
  /** The sourceServerId when the "User" of an online remote device is selected: the sync buttons on the skills, MCP and plugin pages are shown only then. */
  syncSourceServerId: string | null;
  /** Whether the selected device is the device where the current workspace is (entries such as the plugin store that act only on the current workspace show accordingly). */
  isActiveWorkspaceDevice: boolean;
  /** Page key <-> in-device key: the in-device "User" is uniformly written as `"user"`, and sections and forms keep the existing judgment. */
  toLocalScopeKey(pageKey: string): string;
  toPageScopeKey(localKey: string): string;
}
