import {
  Archive,
  Share2,
  Folders,
  Monitor,
  Moon,
  Settings,
  Settings2,
  SlidersHorizontal,
  Package,
  Bot,
  Palette,
  Sun,
  BarChart3,
  Terminal,
  AlarmClock,
  Anchor,
  BookOpen,
  Brain,
  Blocks,
  Globe2,
  Cable,
  WandSparkles,
  HardDrive,
  Keyboard,
  FileSearch,
  RefreshCw,
  User,
} from "lucide-react";
import { isSettingsSectionEnabled, type SettingsSectionId } from "@/lib/settingsNavigation.js";
import { VENDOR_UI_ENABLED } from "@/vendorUiSwitch.js";
import type { Theme } from "@/useTheme.js";

// Vendor-account sections (share management, cross-device sync, remote devices) have no server in this copy;
// hidden from navigation rather than deleted so a vendor-connected build brings them back with the same switch.
const VENDOR_ACCOUNT_SECTION_IDS = new Set<SettingsSectionId>([
  "shares",
  "dataSync",
  "remoteDevices",
]);

function isVendorAccountSectionVisible(sectionId: SettingsSectionId): boolean {
  return VENDOR_UI_ENABLED || !VENDOR_ACCOUNT_SECTION_IDS.has(sectionId);
}

export const THEME_MODES: Array<{
  mode: Theme;
  icon: typeof Sun;
}> = [
  { mode: "system", icon: Monitor },
  { mode: "zai-dark", icon: Moon },
  { mode: "zai-light", icon: Sun },
];

export type SettingsSectionGroupId = "basics" | "agentCapabilities" | "dataAndStats";

interface SettingsSectionDefinition {
  id: SettingsSectionId;
  icon: typeof Settings;
  titleId: string;
  contentTitleId?: string;
  titleBadgeId?: string;
  groupId: SettingsSectionGroupId;
}

const BASE_SETTINGS_SECTION_GROUPS: Array<{
  id: SettingsSectionGroupId;
  titleId: string;
}> = [
  { id: "basics", titleId: "settings.sidebar.group.basics" },
  {
    id: "agentCapabilities",
    titleId: "settings.sidebar.group.agentCapabilities",
  },
  { id: "dataAndStats", titleId: "settings.sidebar.group.dataAndStats" },
];

const BASE_SETTINGS_SECTIONS: SettingsSectionDefinition[] = [
  {
    id: "general",
    icon: Settings2,
    titleId: "settings.systemTitle",
    groupId: "basics",
  },
  {
    id: "appearance",
    icon: Palette,
    titleId: "settings.appearanceTitle",
    groupId: "basics",
  },
  {
    id: "modelProvider",
    icon: Package,
    titleId: "settings.modelProviderTitle",
    groupId: "basics",
  },
  // Personalization (user custom instructions) is the first item of the Agent capability group: edit ~/.spark/AGENTS.md,
  // which takes effect for all sessions (spec: docs/ui/settings-personalization.md).
  {
    id: "personalization",
    icon: User,
    titleId: "settings.personalization.title",
    groupId: "agentCapabilities",
  },
  {
    id: "agentBehavior",
    icon: SlidersHorizontal,
    titleId: "settings.agentBehavior.title",
    groupId: "agentCapabilities",
  },
  {
    id: "memory",
    icon: Brain,
    titleId: "settings.memory",
    groupId: "agentCapabilities",
  },
  {
    id: "subagents",
    icon: Bot,
    titleId: "settings.subagents.title",
    groupId: "agentCapabilities",
  },
  {
    id: "plugin",
    icon: Blocks,
    titleId: "settings.plugins.title",
    groupId: "agentCapabilities",
  },
  {
    id: "mcp",
    icon: Cable,
    titleId: "settings.mcpTitle",
    groupId: "agentCapabilities",
  },
  {
    id: "skill",
    icon: WandSparkles,
    titleId: "settings.skills.title",
    groupId: "agentCapabilities",
  },
  {
    id: "commands",
    icon: Terminal,
    titleId: "settings.commands.title",
    groupId: "agentCapabilities",
  },
  {
    id: "automations",
    icon: AlarmClock,
    titleId: "settings.automations.title",
    titleBadgeId: "settings.automations.betaBadge",
    groupId: "agentCapabilities",
  },
  {
    id: "recipes",
    icon: BookOpen,
    titleId: "settings.recipes.title",
    groupId: "agentCapabilities",
  },
  {
    id: "hooks",
    icon: Anchor,
    titleId: "settings.hooks.title",
    groupId: "agentCapabilities",
  },
  {
    id: "browser",
    icon: Globe2,
    titleId: "settings.browser.title",
    groupId: "basics",
  },
  // Computer control follows "Browser" closely: both are local control entries for the Agent,
  // placed in basic settings so the user understands the relationship of "control the browser / control the whole computer" in one place.
  {
    id: "computerUse",
    icon: Monitor,
    titleId: "settings.computerUse.title",
    groupId: "basics",
  },
  // Remote devices are placed below computer control, keeping the browser and computer control, the two local control entries, adjacent.
  {
    id: "remoteDevices",
    icon: HardDrive,
    titleId: "settings.remoteDevicesTitle",
    contentTitleId: "settings.remoteDevicesTitle",
    groupId: "basics",
  },
  // Keyboard shortcuts are tucked at the end of basic settings, after remote devices.
  {
    id: "shortcuts",
    icon: Keyboard,
    titleId: "settings.shortcuts.title",
    groupId: "basics",
  },
  // Workspace search scope (.forgeignore): basic workspace behavior config for all users, placed at the end of basic settings.
  {
    id: "workspaceFileSearch",
    icon: FileSearch,
    titleId: "settings.workspaceFileSearch.title",
    groupId: "basics",
  },
  // Data sync is the first item of "Data and statistics" (docs/remote/data-sync.md), shown on desktop only.
  {
    id: "dataSync",
    icon: RefreshCw,
    titleId: "remoteSync.title",
    contentTitleId: "remoteSync.title",
    groupId: "dataAndStats",
  },
  {
    id: "usage",
    icon: BarChart3,
    titleId: "settings.usageTitle",
    groupId: "dataAndStats",
  },
  // Project management is placed before archive management (docs/superpowers/specs/2026-10-24-project-management.md).
  {
    id: "projects",
    icon: Folders,
    titleId: "projectManagement.nav",
    groupId: "dataAndStats",
  },
  {
    id: "archives",
    icon: Archive,
    titleId: "archives.nav",
    groupId: "dataAndStats",
  },
  // Share management is placed after archive management, on desktop only (docs/conversation-share-v1.md "Settings page share management").
  {
    id: "shares",
    icon: Share2,
    titleId: "conversationShare.manage.nav",
    groupId: "dataAndStats",
  },
  // The Migration entry in the settings page is temporarily hidden, keeping only the page implementation, so this item can be restored directly later.
  // {
  //   id: "migration",
  //   icon: ArrowLeftRight,
  //   titleId: "settings.migration.title",
  // },
];

// Compatible with existing read-only consumers: the default config represents a Web view without desktop platform capabilities;
// macOS/Windows/Linux must keep adding Computer Use dynamically through createSettingsPageConfig.
export const SETTINGS_SECTIONS = BASE_SETTINGS_SECTIONS.filter(
  (section) =>
    section.id !== "computerUse" &&
    isVendorAccountSectionVisible(section.id) &&
    isSettingsSectionEnabled(section.id),
);

export interface SettingsPageConfigOptions {
  isDesktop?: boolean;
  isMacDesktop?: boolean;
  isWindowsDesktop?: boolean;
}

export function createSettingsPageConfig({
  isDesktop = false,
  isMacDesktop = false,
  isWindowsDesktop = false,
}: SettingsPageConfigOptions = {}) {
  const showComputerUse = isDesktop || isMacDesktop || isWindowsDesktop;
  const settingsSections = BASE_SETTINGS_SECTIONS.filter((section) => {
    if (section.id === "computerUse" && !showComputerUse) return false;
    if (!isVendorAccountSectionVisible(section.id)) return false;
    return isSettingsSectionEnabled(section.id);
  });
  const settingsSectionGroups = BASE_SETTINGS_SECTION_GROUPS.map((group) => ({
    ...group,
    sections: settingsSections.filter((section) => section.groupId === group.id),
  })).filter((group) => group.sections.length > 0);

  return { settingsSectionGroups, settingsSections };
}

export function resolveSettingsSectionForPlatform(
  section: SettingsSectionId,
  visibleSections: ReadonlyArray<Pick<SettingsSectionDefinition, "id">>,
  fallbackSection: SettingsSectionId = "general",
): SettingsSectionId {
  if (visibleSections.some((candidate) => candidate.id === section)) return section;
  if (visibleSections.some((candidate) => candidate.id === fallbackSection)) {
    return fallbackSection;
  }
  return visibleSections[0]?.id ?? "general";
}

export const SETTINGS_SECTION_GROUPS = BASE_SETTINGS_SECTION_GROUPS.map((group) => ({
  ...group,
  sections: SETTINGS_SECTIONS.filter((section) => section.groupId === group.id),
})).filter((group) => group.sections.length > 0);

export type { SettingsSectionId };

/** Settings pages that depend on local Source Server management and device connections, not shown on Web and phone remote control. */
const DESKTOP_ONLY_SETTINGS_SECTIONS = new Set<SettingsSectionId>([
  "remoteDevices",
  "dataSync",
  "shares",
]);

export function isSettingsSectionAvailable(
  section: SettingsSectionId,
  isDesktop: boolean,
): boolean {
  return isDesktop || !DESKTOP_ONLY_SETTINGS_SECTIONS.has(section);
}
