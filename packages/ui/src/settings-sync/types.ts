import type {
  SettingsSyncAgent,
  SettingsSyncCategory,
  SettingsSyncDiscoveryResult,
  SettingsSyncImportResult,
} from "@spark/shared";

export type SettingsSyncUiStep = "selection" | "importing" | "complete";

export interface SettingsSyncUiTask {
  id: string;
  agent: SettingsSyncAgent;
  category: SettingsSyncCategory;
  discoveredCount: number;
  status: "pending" | "running" | "success" | "skipped" | "failed";
}

export interface SettingsSyncUiState {
  open: boolean;
  loading: boolean;
  importing: boolean;
  step: SettingsSyncUiStep;
  discovery: SettingsSyncDiscoveryResult | null;
  selectedKeys: string[];
  tasks: SettingsSyncUiTask[];
  result: SettingsSyncImportResult | null;
  /** The number of entries counted as failed because they need a project to import and no project is open. */
  workspaceRequiredCount: number;
  error: string | null;
}
