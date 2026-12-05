import type { SettingsSectionId } from "@/lib/settingsNavigation.js";
import type { SettingsSearchId } from "@/settings-search/settingsSearchIndex.js";

/** Navigates only to a category or a fixed settings row; callers must not change setting values based on it. */
export interface SettingsSearchResult {
  section: SettingsSectionId;
  setting?: SettingsSearchId;
}

export type { SettingsSearchId } from "@/settings-search/settingsSearchIndex.js";
export { useSettingsSearchTarget } from "@/settings-search/SettingsSearchTarget.js";
