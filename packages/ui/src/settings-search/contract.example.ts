import type { SettingsSearchResult } from "@/settings-search/contract.js";

/** Search results are handed to SettingsPage's original navigation; after the settings row mounts it is located by id. */
export const fontSizeSearchResult = {
  section: "appearance",
  setting: "settings.uiFontSize",
} satisfies SettingsSearchResult;
