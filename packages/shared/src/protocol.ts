import type { LeanToolsMode } from "./lean-tools.js";
import type { SparkRecipe } from "./recipe-types.js";
import type { RemoteAssetInstallMode } from "./remoteAssetInstallMode.js";
import type { RemoteResourcePackageSelection } from "./remoteResourcePackages.js";
import type { ProviderFamilyDomain } from "./model-provider-family.js";
import type { ProviderFamilyConnectionSelectionSettings } from "./provider-family-connection-selection.js";
import type { SparkProvider } from "./zcode-task-types-core.js";
import type { WorkspacePurpose } from "./workspacePurpose.js";
import type { DynamicWorkflowMode } from "./dynamic-workflow-feature.js";
import type { EmbeddedBrowserViewportPreference } from "./browser-use/command-metadata.js";
import type { AppToolSearchMode } from "./app-runtime-preferences.js";

// ── Domain types ──

export interface FileEntry {
  name: string;
  path: string;
  type: "file" | "directory";
  /** An old remote server may not return it; the caller should treat it as false. */
  isSymbolicLink?: boolean;
}

export interface FileStat {
  path: string;
  type: "file" | "directory";
  /** The file byte size; an old remote server may not return it, and the caller must treat it as undefined. */
  size?: number;
  /** The file last modified time; share chunked reads use it to detect concurrent rewrites during the read. */
  mtimeMs?: number;
}

/** A file system change event (directory-level granularity) */
export interface FileWatchEvent {
  /** The directory path where the change occurred */
  dirPath: string;
  /**
   * Returns the full path of the change when the underlying watcher can confirm it.
   * Omitted when the old Host or the platform returned no filename, or the same debounce window contains multiple paths, and the caller should refresh conservatively.
   */
  changedPath?: string;
}

export interface FileTextSlice {
  path: string;
  content: string;
  offset: number;
  bytesRead: number;
  totalBytes: number;
  truncated: boolean;
  isBinary: boolean;
}

export interface FileMediaPreview {
  path: string;
  mediaType: string;
  dataBase64: string;
  totalBytes: number;
}

export interface FileBinaryPreview {
  path: string;
  dataBase64: string;
  totalBytes: number;
}

export interface WorkspaceFileEntry {
  name: string;
  path: string;
  relativePath: string;
  type: "file" | "directory";
}

export interface SystemInfo {
  homedir: string;
  platform: string;
}

/**
 * The supported UI languages (BCP-47). The order is the display order of the settings page dropdown.
 * For the steps to add a language see docs/i18n/ui-locales.md.
 */
export const SUPPORTED_LOCALES = ["zh-CN", "en-US", "ja-JP", "ru-RU", "ko-KR"] as const;

/** The supported languages */
export type Locale = (typeof SUPPORTED_LOCALES)[number];

/** The UI language preference; system means following the system language of the current running side. */
export type LocalePreference = "system" | Locale;

/** The interaction behavior when continuing to type while Spark is running */
export type SparkInteractionBehavior = "queue" | "guide";

/** The desktop Electron auto update release channel. */
export type ElectronReleaseChannel = "stable" | "preview";

/** The integrated terminal shell dialects the Windows Bash tool can use. */
export type IntegratedTerminalShellDialect = "cmd" | "git-bash";

/** The user's choice of the Windows Bash shell in the settings page. */
export type IntegratedTerminalShellSelection =
  | { mode: "auto" }
  | {
      mode: "shell";
      dialect: IntegratedTerminalShellDialect;
      id: string;
      label: string;
      path: string;
    };

/** The Windows shell options the current host can recognize. */
export interface IntegratedTerminalShellOption {
  dialect: IntegratedTerminalShellDialect;
  id: string;
  label: string;
  path: string;
  source: "system" | "path";
}

/** The default language */
export const DEFAULT_LOCALE: Locale = "zh-CN";

// ── Workspace / Tab ──

/** The unique identifier of a tab */
export type TabId = string;

/** The state of a single tab */
export interface TabState {
  id: TabId;
  /** The workspace absolute path */
  workspacePath: string;
  /** The display name, usually the last segment of the path */
  label: string;
}

export interface SSHRemoteTargetSnapshot {
  kind: "ssh";
  host: string;
  port?: number;
  username: string;
  /** The SSH config Host alias the user chose when establishing the connection, used only for UI display. */
  sshConfigAlias?: string;
  privateKeyPath?: string;
  assetInstallMode?: RemoteAssetInstallMode;
  resourcePackages?: RemoteResourcePackageSelection;
  /**
   * The SSH password is not written to setting.json.
   * Only the key name of credentialService is saved here, and the real password is read from secure storage on restore.
   */
  passwordCredentialKey?: string;
  /**
   * The private key passphrase is not written to setting.json.
   * Only the key name of credentialService is saved here, and the real passphrase is read from secure storage on restore.
   */
  privateKeyPassphraseCredentialKey?: string;
}

export interface WSLRemoteTargetSnapshot {
  kind: "wsl";
  distro?: string;
  user?: string;
}

export interface DockerRemoteTargetSnapshot {
  kind: "docker";
  container: string;
}

export interface ServerRemoteTargetSnapshot {
  kind: "server";
  url: string;
  name?: string;
  workspacePath?: string;
  serverId?: string;
  /**
   * The Server token is not written to setting.json.
   * Only the key name of credentialService is saved here, and the real token is read on restore.
   */
  tokenCredentialKey?: string;
}

export type RemoteTargetSnapshot =
  | SSHRemoteTargetSnapshot
  | WSLRemoteTargetSnapshot
  | DockerRemoteTargetSnapshot
  | ServerRemoteTargetSnapshot;

export interface RemoteWorkspaceSessionSnapshot {
  /** The real absolute path of the remote workspace */
  workspacePath: string;
  /** The user-visible workspace category; when an old remote snapshot lacks it, it is read as project for compatibility. */
  workspacePurpose?: WorkspacePurpose;
  /** The local workspace path when the remote connection was initiated, used only for MCP filesystem path rewriting. */
  localWorkspacePath?: string;
  /** The stable identity key of the remote workspace (authority + canonicalPath). */
  workspaceIdentity?: string;
  /** A recoverable snapshot of the remote connection target */
  target: RemoteTargetSnapshot;
  /** The timestamp of the most recent successful open of this workspace */
  lastOpenedAt: number;
  /** The result of the most recent restore/reconnect */
  lastConnectionStatus: "connected" | "failed";
  /** The reason of the most recent failure; cleared after a success */
  lastConnectionError?: string;
  /** The error code of the most recent failure, written and cleared together with lastConnectionError; a wait point is also written as a failure, and the two kinds cannot be told apart from the text alone */
  lastConnectionErrorCode?: string;
}

export interface LocalWorkspaceSessionEntry {
  kind: "local";
  workspacePath: string;
  /** The project display category; old data defaults to project, and conversation still uses the real workspacePath as cwd/key. */
  workspacePurpose?: WorkspacePurpose;
}

export interface RemoteWorkspaceSessionEntry extends RemoteWorkspaceSessionSnapshot {
  kind: "remote";
}

export type PersistedWorkspaceSessionEntry =
  | LocalWorkspaceSessionEntry
  | RemoteWorkspaceSessionEntry;

// ── Process Monitor ──

/** The resource manager category: base service / task process / built-in plugin / community plugin */
export type ResourceUsageCategory = "base" | "task" | "builtin-plugin" | "community-plugin";

/** The group key of a base service; the group key of a plugin is the plugin name or the MCP server name */
export type ResourceUsageBaseGroupKey = "main" | "gpu" | "renderer" | "host" | "cli" | "utility";

/** One process row in the resource manager (CPU is a whole-machine normalized percentage, memory is in bytes) */
export interface ResourceUsageProcess {
  pid: number;
  /** The process display name, such as zcode-main / zcode-agent-zcode-demo / node_repl */
  name: string;
  category: ResourceUsageCategory;
  groupKey: string;
  groupLabel: string;
  cpuPercent: number;
  memoryBytes: number;
  /** false means only the topology is known and the metrics have not been collected yet (shown as a dash) */
  sampled: boolean;
}

/** An external process row sampled on the Host side (Agent / MCP / terminal and so on), merged into the snapshot by main */
export type HostResourceUsageProcess = Omit<ResourceUsageProcess, "sampled">;

/** One complete snapshot of the resource manager, returned after the main process merges Electron metrics, the system totals and the Host samples */
export interface ResourceUsageSnapshot {
  sampledAt: number;
  logicalCpuCount: number;
  system: {
    cpuPercent: number;
    memoryTotalBytes: number;
    memoryUsedBytes: number;
  };
  app: {
    cpuPercent: number;
    memoryBytes: number;
  };
  processes: ResourceUsageProcess[];
}

export interface AppSettings {
  /** The current App/Host no longer shows the pre-submit experience plan recommendation; it changes no entry's model selection. */
  startPlanRecommendationDismissed?: boolean;
  recentProjects: string[]; // The recent projects list, keeping at most 10
  /** Saved one-click starters from Settings > Recipes; [] when none. */
  recipes: SparkRecipe[];
  locale: Locale; // The UI language
  /**
   * The shortcut bindings overridden by the user (command ID -> array of binding strings, for the format see shortcutCommands.ts).
   * Only user overrides are stored: commands not overridden are not written to disk, and on read they are merged with the SHORTCUT_COMMANDS default bindings;
   * the override semantics is whole-group replacement (for example, when the two default bindings of openCommandCenter are overridden, both become invalid).
   */
  shortcutBindings?: Record<string, string[]>;
  /** The UI language preference; locale saves the actual language after resolving the preference, for non-browser contexts such as main/menu/remote control. */
  localePreference?: LocalePreference;
  /** Whether to inherit the system terminal profile, shell environment and fonts as far as possible */
  terminalInheritSystemProfile?: boolean;
  /** The terminal font explicitly overridden by the user; when empty it is auto-detected from the system terminal config */
  terminalFontFamily?: string;
  /** The local shell the Bash tool uses on Windows; chosen automatically when not configured. */
  integratedTerminalShell?: IntegratedTerminalShellSelection;
  /** The HTTP/HTTPS egress proxy, for example http://127.0.0.1:7890; when empty it connects directly. Takes effect the next time the app/agent starts. */
  httpProxy?: string;
  /** The proxy bypass rules, for example localhost,127.0.0.1,.example.com; they affect the renderer only when httpProxy exists, and the agent/tool still follow the explicit environment. */
  httpProxyNoProxy?: string;
  /** The custom PEM root certificate path; the next time the app/agent starts it is used for renderer validation and the agent NODE_EXTRA_CA_CERTS. */
  httpProxyCaCertPath?: string;
  /** The auto-preparation preference for locally preinstalled tools; written by the preinstalled tools process. */
  preinstalledToolsAutoInstall?: boolean;
  /** The tools for which the Agent disables the preinstalled version; all enabled by default, written only by the local preinstall process. */
  preinstalledToolsAgentDisabled?: string[];
  /**
   * The built-in browser ignores HTTPS certificate validation errors (self-signed, expired, domain mismatch and so on), for accessing intranet test sites.
   * Affects only the built-in browser egress, not Spark's own requests to the backend and the model API. Off by default, and takes effect after a restart.
   */
  embeddedBrowserAllowInsecureCertificates?: boolean;
  /** When a local .html file is single-clicked in the file tree, open it in the built-in browser (default false: keep the source preview). The right-click Open action is always the source preview. */
  fileTreeHtmlClickOpensBrowser?: boolean;
  /** The vendor engine download switch (default false). When on it only shows a warning and never blocks; the download happens only on the next prepare:glm. */
  vendorEngineEnabled?: boolean;
  /** The optional time limit (in minutes) of the first remote setup. 0 = off (default). When time is up it only cancels and gives an explanation. */
  remoteSetupTimeLimitMinutes?: number;
  /** Cafe mode: the minutes (0 = off) and the expiry time (millisecond timestamp, 0 = not started). On expiry it only closes the remote sessions, and deletes no files. */
  cafeModeMinutes?: number;
  cafeModeExpiresAt?: number;
  /** Idea 2: watch the workspace for comments ending in AI! / AI? and pick them up into the active session. OFF by default; a stray comment must never silently trigger edits. */
  aiCommentWatchEnabled?: boolean;
  /** v142: private update check against his own repo, once a day at most, click-to-download. ON by default; he can switch it off. The timestamp throttles the daily check. */
  privateUpdateCheckEnabled?: boolean;
  /** v148: welcome animation on a normal launch (never on an update). ON by default; he can switch it off. */
  welcomeAnimationEnabled?: boolean;
  welcomeDesktopCaptureEnabled?: boolean;
  privateUpdateLastCheckMs?: number;
  /** The one-time display preference when a human user actively opens a Browser tab; Agent Browser Use neither reads nor writes it. */
  embeddedBrowserViewportPreference?: EmbeddedBrowserViewportPreference;
  /**
   * The user has turned off the Computer Use button of the input box in the settings page (the internal hidden state).
   * The hidden semantics is taken rather than visible: undefined means shown by default, and old users need no data migration.
   * After it is turned off the button is no longer rendered, and does not self-heal on restart or version update, and can only be turned on again in the settings page.
   */
  computerUseComposerEntryHidden?: boolean;
  /** The master switch for auto-archiving old sessions */
  taskAutoArchiveEnabled?: boolean;
  /** The one-time off marker after the auto-archive fix; used only for settings migration, and takes no part in the archive judgment. */
  taskAutoArchiveResetVersion?: 1;
  /** The auto-archive threshold; a task whose last update time is earlier than this number of days is allowed to be archived */
  taskAutoArchiveOlderThanDays?: number;
  /** On desktop, hide to the tray and stay resident when the window is closed (Windows/Linux; spec: docs/desktop/linux-close-to-tray.md) */
  closeToTrayOnWindows?: boolean;
  /** Prevent the system idle sleep while an idle-time task is executing (a manual switch, which cannot guard against closing the lid). */
  keepAwakeWhileRunning?: boolean;
  /** The local offline push report switch, treated as on by default (spec: docs/web-remote-control/mobile-event-push.md 6.4). */
  mobilePushEnabled?: boolean;
  /** Whether the one-time migration of the Windows close-to-tray default has been executed; used only for settings migration, and takes no part in business judgment. */
  closeToTrayOnWindowsMigrationInitialized?: boolean;
  /**
   * Whether the one-time reset migration of the Linux close-to-tray default (off) has been executed.
   * The shared migration has no platform concept and once set existing Linux users to true, while Linux previously had no settings entry,
   * and the main process bootstrap uses this marker to reset first-launch Linux users to off by default, once.
   */
  closeToTrayLinuxMigrationInitialized?: boolean;
  /** The desktop global page zoom level; used to restore the UI zoom after a restart, and ignored by Web/phone. */
  desktopZoomLevel?: number;
  /** The most recent non-maximized width and height of the desktop main window and the maximized state; ignored by Web/phone. */
  desktopWindowSize?: {
    width: number;
    height: number;
    maximized: boolean;
  };
  /** The desktop Chromium hardware acceleration switch; takes effect only early in the main process on the next launch, and is ignored by Web/phone. */
  desktopChromiumHardwareAccelerationEnabled?: boolean;
  /** Whether to show the model thinking process in the message stream */
  messageStreamShowReasoning?: boolean;
  // TODO(settings-schema-version): once it can be proven that all supported upgrade paths have run this migration, switch to a unified settings schema version, and delete this marker, the migration function and the persistence check together.
  /** Whether the one-time migration of the default for showing the model thinking process has been executed; used only for settings migration, and takes no part in message rendering judgment. */
  messageStreamShowReasoningMigrationInitialized?: boolean;
  /** Whether to show the todo tool rendering in the message stream; does not affect the todo in the summary panel */
  messageStreamShowTodos?: boolean;
  /** When continuing to type while Spark is running, whether to queue for the next round or steer to run after the next tool call */
  sparkInteractionBehavior?: SparkInteractionBehavior;
  /** Whether to allow auto-continue when an Agent question goes unanswered for five minutes; when missing it is treated as on for compatibility with old configs. */
  askUserQuestionAutoResolutionEnabled?: boolean;
  /** Off by default, and controls plugin discovery and recommendation in conversations; manual installation in the settings page stays available. */
  pluginAutoRecommendationEnabled?: boolean;
  /** Whether to keep Model I/O in full; when on there is no rotation, no quota reset, no compression or trimming, and authentication information is still redacted. */
  modelIoFullRetentionEnabled?: boolean;
  /** Spark: record full model input/output to disk for debugging. Off by default; SPARK_RECORD_MODEL_IO=1 also turns it on. */
  modelIoRecordingEnabled?: boolean;
  gitContextSharingEnabled?: boolean;
  /**
   * The dynamic workflow mode the user chose (docs/dynamic-workflow/launch.md, section 'The user's choice'). Absent = follow the mode
   * offered by the server; it takes effect only when the feature is offered. When the offered mode is chosen again the field is deleted, and untouched installs keep following the server flip.
   */
  dynamicWorkflowMode?: DynamicWorkflowMode;
  /** The enabled built-in Agent CLI; the UI still shows it externally as 'Install', and the underlying semantics stay as enabling a built-in capability. */
  enabledBuiltinAgentCliProviders?: SparkProvider[];
  /** The only structured connection selection currently held per Provider Family in the settings page. */
  providerFamilyConnectionSelections?: ProviderFamilyConnectionSelectionSettings;
  /** The ZAI / BigModel provider family runtime domain confirmed after the user connected successfully through the WelcomeScreen. */
  providerFamilyDomain?: ProviderFamilyDomain;
  /** The time providerFamilyDomain was last set or cleared. */
  providerFamilyDomainUpdatedAt?: number;
  /** Whether the old oauth/provider state has already attempted to migrate to providerFamilyDomain. */
  providerFamilyDomainMigrated?: boolean;
  /** Whether a new or cold-restored Session injects the bfs/ugrep enhancement for Bash; enabled by default. */
  nativeSearchEnhancementsEnabled?: boolean;
  /** Read on creation or cold restore; an existing Runtime keeps its original policy. */
  toolSearchMode?: AppToolSearchMode;
  /** Lean tools for small local models (auto/on/plus/off). Read when a session starts. Default auto. */
  leanToolsMode?: LeanToolsMode;
  /** The token budget reminder; read on creation or cold restore, and an existing Runtime keeps its original value. Off by default. */
  totalTokensReminderEnabled?: boolean;
  /** Whether the Agent always runs in the background; read on creation or cold restore, and an existing Runtime keeps its original value. On by default. */
  agentAlwaysBackgroundEnabled?: boolean;
  /** Whether a new or cold-restored Session enables Memory; off by default. */
  memoryEnabled?: boolean;
  /** The Agent reply language (free text, follows the conversation language when unset); written only by Main, see docs/i18n/agent-reply-language.md. */
  replyLanguage?: string;
  onboardingOccupation?:
    | "office"
    | "developer"
    | "independent"
    | "infrastructure"
    | "product"
    | "design"
    | "student"
    | "creator"
    | "operations"
    | "marketing"
    | "finance"
    | "accounting"
    | "legal"
    | "other"
    | null;
  proactiveSuggestionsEnabled?: boolean;
  /** The new version saves only the active execution directory; it does not express project/connection membership, and null means an explicit clear. */
  lastActiveWorkspace?: PersistedWorkspaceSessionEntry | null;
  /** Derived by the Host from the project/local entry, for old versions to read as a downgrade; the new version does not treat it as the entry truth. */
  lastWorkspaceSession?: PersistedWorkspaceSessionEntry[];
  /** The canonical conversation backing workspace already resolved for each Source Server. */
  remoteConversationWorkspaceBySourceServerId?: Record<
    string,
    {
      workspacePath: string;
      lastResolvedAt: number;
    }
  >;
  /** The Source Servers the R3 control side has recognized; the running state is still authoritatively provided by the remote Server. */
  sourceServers?: import("./source-server/contracts.js").SourceServerRecord[];
  /** The route by which R3 reaches a Source Server; saves only the credential key, and no secret. */
  connectionProfiles?: import("./source-server/contracts.js").ConnectionProfile[];
  /** The R3 workspace open history; the connection route is separated from the workspace entity. */
  sourceServerWorkspaceHistory?: import("./source-server/contracts.js").SourceServerWorkspaceHistoryEntry[];
  /** Whether the desktop executes a Source Server silent reconnect at startup; when missing it is treated as true for compatibility with old settings. */
  remoteStartupAutoReconnectEnabled?: boolean;
  sourceServerDirectoryMigrationVersion?: 1;
  /** Old clients accept only 2; kept for rollback compatibility, and the new introduction does not use this field to judge read. */
  remoteBoundaryOnboardingVersion?: 2;
  /** Means only that the user explicitly confirmed the continuous-running introduction. */
  remoteBoundaryIntroAcknowledgedVersion?: 1;
  /** The index of the tab that was active at the last close */
  lastActiveTabIndex?: number;
  /** The last active taskId of each workspace, restored automatically on the next open */
  lastActiveTaskByWorkspace?: Record<string, string>;
  /** The root path of the data directory (replaces homedir), defaulting to os.homedir(); the .spark/v2 suffix is unchanged */
  dataBaseDir?: string;
  /** The release notes waiting to be shown at the first launch after the auto update install completes */
  pendingPostUpdateReleaseNotes?: {
    version: string;
    title: string;
    markdown: string;
    releaseDate?: string;
    releaseNotesByLocale?: Partial<Record<Locale, { title: string; markdown: string }>>;
  };
  /** The settings page 'Receive preview auto updates' preference; read only by desktop auto update. */
  receivePreviewUpdates?: boolean;
  /** The settings page / update popup 'Automatically download and install updates later' preference; read only by desktop auto update. */
  autoDownloadAndInstallUpdates?: boolean;
  /** The Electron auto update version the user skipped; isolated by channel, to keep stable / preview from masking each other. */
  skippedElectronUpdateVersions?: Partial<Record<ElectronReleaseChannel, string>>;
  /** Whether the first-launch settings sync prompt has been consumed; it means only that the popup no longer appears, and does not mean the import succeeded. */
  settingsSyncFirstRunPromptHandled?: boolean;
  /** The non-sensitive device identity of the external Web remote control relay; passHash must be stored in credentialService. */
  /** The V2 non-sensitive registration identity; the JWT and one-time token are not persisted in AppSettings. */
  webRemoteControlRelayV2Device?: {
    deviceSid: string;
    userId: string;
    endpointOrigin: string;
  };
  webRemoteControlExternalRelayDevice?: {
    deviceSid: string;
  };
  /** The target when Web remote control was last successfully enabled; missing means the user explicitly turned it off, and it is not restored automatically. */
  webRemoteControlLastEnabledContext?: {
    workspacePath: string;
    workspaceIdentity?: string;
    initialTaskId?: string;
  };
  /** The temporary endpoint override in the settings page; the official/test default base url is managed by the SPARK_BASE_URL env. */
  sparkEndpointOrigin?: string;
}
