/**
 * settings-scope standard call example: config directory table + management snapshot -> menu groups; selected key -> read/write target.
 */
import type { ConfigWorkspaceTarget, SettingsScopeDeviceState } from "./contract.js";
import { buildSettingsScopeGroups, resolveSettingsScope } from "./index.js";

export function exampleSettingsScope(params: {
  targets: readonly ConfigWorkspaceTarget[];
  devices: readonly SettingsScopeDeviceState[];
  selectedScopeKey: string;
}) {
  const context = { ...params, remoteUserAvailable: true };
  return {
    groups: buildSettingsScopeGroups(context),
    resolution: resolveSettingsScope(params.selectedScopeKey, context),
  };
}
