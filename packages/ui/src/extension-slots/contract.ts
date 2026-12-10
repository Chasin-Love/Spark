import type {
  ContributionSnapshot,
  ExtensionHostStatus,
  ExtensionLogEntry,
  ExtensionStaticTable,
  ExtensionViewInput,
  LocalizedText,
  SlotBadge,
  SlotValue,
  StaticSlotItem,
  StaticView,
  WorkspaceRef,
} from "@spark/shared/extension-host";
import type { ModelSelection, SparkPluginMentionItem } from "@spark/shared";
import type { DraftPluginUiOpenRequest } from "@/plugin-ui/contract.js";

// Public contract of extension-slots (docs/plugins/extension-host.md §4, §6, §16.1).
// The Renderer holds only the latest copy of three pieces of data: the static table (Window Host), the contribution table snapshot (extension process: running state and dynamic values),
// and the extension process state (Main). Slot entries are the merge of the three; slot components only render data, and styling is decided by the shell.

/** The three latest copies held by the Renderer; the merge function (domain/slotSelectors.ts) only reads them. */
export interface ExtensionSlotsSources {
  table: ExtensionStaticTable | null;
  snapshot: ContributionSnapshot | null;
  status: ExtensionHostStatus | null;
}

/** The "Permissions" block on the plugin detail page (§17.7): reads the grant state by plugin id, and is not rendered when there is none. */
export interface ExtensionPermissionsSectionProps {
  pluginId: string;
}

/** Input of composer.mention (§16.6): the composer's current scope and the query after `@`. */
export interface ComposerMentionSlotProps {
  workspacePath: string;
  workspaceIdentity?: string;
  /** Effective session: a real session, or a draft's warm-up session. Tool entries need a session and are not shown without one. */
  sessionId: string | null;
  query: string;
  /** True while the `@` panel is open. When closed, no query is sent and existing results are not cleared (an approval closes the panel, see §16.6). */
  enabled: boolean;
}

/** One plugin group in the `@` panel: one composer.mention entry. Groups that are not shown (old CLI, empty result) are not returned. */
export interface ComposerMentionGroup {
  /** Global id of the entry. */
  itemId: string;
  pluginId: string;
  pluginName: string;
  /** Group name: entry title → command title (command target) → plugin name. */
  title: LocalizedText;
  /**
   * loading: no result yet; ready: the most recently adopted candidates (still shown while a new query is in flight);
   * error: one error row inside the group (errorCode); stopped: the extension process has stopped, command entries are unavailable.
   */
  state: "loading" | "ready" | "error" | "stopped";
  items: SparkPluginMentionItem[];
  errorCode?: string;
}

export interface ComposerStatusSlotProps {
  workspacePath: string | null | undefined;
  workspaceIdentity?: string | null;
  /** The draft's warm-up session id; with no session, only values of the App and workspace scopes are shown. */
  sessionId: string | null | undefined;
}

/** One slot entry to render: static declaration ⊕ running state ⊕ dynamic values merged by scope. */
export interface ExtensionSlotEntry {
  item: StaticSlotItem;
  pluginName: string;
  value: SlotValue;
  /**
   * The target is in the extension process (view, command) and the extension process has stopped: the entry is unavailable and shows "Extension stopped",
   * and a click reloads instead. Entries that do not go through the extension process, such as MCP App, are always false.
   */
  hostStopped: boolean;
}

/** Launch page problem row: at most one per plugin. invalid carries the field path. */
export interface ExtensionProblem {
  pluginId: string;
  name: string;
  version?: string;
  state: "failed" | "invalid" | "incompatible";
  reason: string;
  path?: string;
}

export interface ComposerStatusSlotModel {
  items: ExtensionSlotEntry[];
  /** Runs a command (command global id) in the current session scope; a failure is only logged. */
  runCommand(commandId: string): void;
}

export interface ExtensionLauncherModel {
  /** View entries of sidePane.launcher (dynamic values already merged by scope and visible=false filtered out). */
  views: ExtensionLauncherViewItem[];
  /** Opens the view tab; null when not inside a provider. */
  openView: OpenExtensionView | null;
  /** Manifest problems (extension invalid, incompatible, entry unavailable) and activation failures. */
  problems: ExtensionProblem[];
  /** The extension process has stopped (crash budget exhausted). */
  stopped: boolean;
  /** Reload extensions; null when there is no extension facade. */
  reload: (() => void) | null;
  /**
   * Open entry for the "Extension logs" row (§16.8): present only when the static table has a plugin with an extension (any manifest state) or the extension process has stopped;
   * otherwise null (with no extensions the buffer holds only supervisor rows).
   */
  openLogs: OpenExtensionLogs | null;
  /** Plugins waiting for activation confirmation after a plugin store install (§17.7): one "Needs confirmation" row each. */
  pendingActivations: Array<{ pluginId: string; name: string }>;
}

export interface ExtensionLauncherViewItem {
  /** Global id of the entry. */
  itemId: string;
  /** Global id of the view. */
  viewId: string;
  title: LocalizedText;
  icon?: string;
  /** Plugin name of the owning extension, used as the launch page row's description. */
  pluginName: string;
  /** Hover hint for dynamic values. */
  tooltip?: string;
  /** The extension process has stopped: the row shows "Extension stopped" and the action becomes reload. */
  hostStopped: boolean;
}

export interface ExtensionLauncherSectionProps {
  /** Current workspace: dynamic values of sidePane.launcher are merged by workspace scope. */
  workspacePath?: string | null;
  workspaceIdentity?: string | null;
}

/**
 * Extension view tab (docs/plugins/extension-host.md §8): workspace-level, with the same visibility rules as developer-tools,
 * kept after a draft sends its first message and after switching sessions. The id is derived from the view global id, and the same view opens only once in a sidebar;
 * a file opened by file.viewer additionally carries a relative path (`extension-view:<viewId>:file:<path>`), one tab per file (§16.5).
 * In memory only (like other sidebar tabs); the title and icon are taken from the static table at open time (a file tab's title is the file name).
 */
export interface ExtensionViewSidePaneTab {
  id: `extension-view:${string}`;
  type: "extension-view";
  viewId: string;
  title: LocalizedText;
  icon?: string;
  /** Open target: carried when file.viewer opens a file, and passed to the view instance's view.input. */
  input?: ExtensionViewInput;
  /**
   * The view declares scope: "app" (§18.1 H5): recorded from the static table at open time. Such a tab follows the current workspace,
   * and switching workspaces neither unmounts it nor rebuilds the instance. File tabs of file.viewer do not carry it.
   */
  appScoped?: true;
  ownerTaskId?: string | null;
  workspaceKey?: string | null;
  openedAt?: number;
}

/** The sidebar's current target: the focused pane's session (a draft uses its warm-up session), which determines the view instance's scope. */
export interface ExtensionViewTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  sessionId: string | null;
}

/** The screen session that a conversation pane reports to the Window Host (③ Renderer report). */
export interface WorkbenchPaneReport {
  paneId: string;
  /** Effective session: a real session id, or a draft's warm-up session id; not reported when there is none yet. */
  sessionId: string | null;
  workspacePath: string;
  workspaceIdentity?: string;
  isDraft: boolean;
  focused: boolean;
  /** The draft's selected model (Renderer only); real sessions do not carry it. */
  draftModel?: ModelSelection;
}

export interface ExtensionViewPaneProps {
  tab: ExtensionViewSidePaneTab;
  /** The tab is visible (sidebar expanded and it is the current tab). */
  visible: boolean;
  target: ExtensionViewTarget;
  /** The page's ui/open-link (only http(s) is allowed). */
  onOpenExternal?: (url: string) => void;
}

/** Opens an extension view tab: shared by launch page entries and the views.open capability. Returns false when the view does not exist. */
export type OpenExtensionView = (viewId: string) => boolean;

/**
 * Capability workbench.startDraft (docs/plugins/extension-host.md §18.1 H2) is run by the App layer: opens a new draft with prefilled text,
 * going through Root's new task (the same path as the plugin marketplace "Try"), without sending automatically. Returning false means this window cannot create a draft
 * (for example the current workspace is read-only and no workspace is specified); a draft preparation failure is shown to the user by Root and is not returned here.
 */
export type StartExtensionDraft = (request: { text: string; workspace?: WorkspaceRef }) => boolean;

/** The part of the nav.primary slot (§16.4) provided by the Shell: passed to NavPrimarySlot through sidebar props. */
export interface NavPrimarySlotHost {
  /** The Shell's current task id (null for a draft): used to find the session when the focused pane has not registered one (same as usePluginUiPaneTarget). */
  sessionId: string | null;
  /** With no session, first enter the root draft and then open the MCP App page (the Shell's handleOpenDraftPluginUi). */
  onOpenDraftUi?: (request: DraftPluginUiOpenRequest) => void;
  /** When the main view is not the conversation, first go back to the conversation: the right panel is shown only in the main conversation view. */
  onShowChat?: () => void;
}

export interface NavPrimarySlotProps extends NavPrimarySlotHost {
  workspacePath: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
}

/** One navigation entry: static declaration ⊕ dynamic values of the App scope. */
export interface NavPrimaryItem {
  /** Global id of the entry. */
  itemId: string;
  pluginId: string;
  pluginName: string;
  /** Entry title; falls back to the view title (view target), then to the plugin name. */
  title: LocalizedText;
  icon?: string;
  tooltip?: string;
  /** Unread marker of the extension settings (§18.1 H11): an unread count or "dot". */
  badge?: SlotBadge;
  /** view is the view global id, surface is `ui.surfaces[].id`. */
  target: { kind: "view" | "surface"; id: string };
  /** View target and the extension process has stopped: shows "Extension stopped", and a click reloads instead. */
  hostStopped: boolean;
}

export interface NavPrimarySlotModel {
  /** Sorted by title in the current language (ties by plugin id); label is the resolved title. */
  items: Array<NavPrimaryItem & { label: string }>;
  open(item: NavPrimaryItem): void;
}

/** Opens an MCP App page (surface target, §16.3). */
export interface SlotSurfaceTarget {
  /** Global id of the entry that started the open (for logs). */
  itemId: string;
  pluginId: string;
  surfaceId: string;
}

/** The viewer that file.viewer selected for a file (§16.5). */
export interface FileViewerRoute {
  itemId: string;
  pluginId: string;
  /** view is the view global id, surface is `ui.surfaces[].id`. */
  target: { kind: "view" | "surface"; id: string };
  /** View declaration of the view target (the tab's icon). */
  view?: StaticView;
}

/** Finds a plugin viewer by file path; returns null when no viewer is available (falls back to the built-in preview). */
export type FileViewerRouter = (path: string) => FileViewerRoute | null;

/**
 * Extension logs tab (docs/plugins/extension-host.md §16.8): workspace-level, with the same visibility rules as developer-tools,
 * one per sidebar (fixed id). The owner of the log buffer is Main, and the tab only shows the projection of the Renderer log store.
 */
export interface ExtensionLogsSidePaneTab {
  id: "extension-logs";
  type: "extension-logs";
  ownerTaskId?: string | null;
  workspaceKey?: string | null;
  openedAt?: number;
}

/** Opens (or focuses) the extension logs tab: shared by the launch page "Extension logs" row and the command center. */
export type OpenExtensionLogs = () => void;

/** Source filter: all, the extension process (rows with no plugin id), or one plugin. */
export type ExtensionLogSourceFilter = "all" | "host" | `plugin:${string}`;
/** Level filter: all, warnings and above, or errors only. */
export type ExtensionLogLevelFilter = "all" | "warn" | "error";

/** Render model of the logs tab: the latest copy of the Renderer log store (at most 2000 entries, excluding the cleared part). */
export interface ExtensionLogsModel {
  entries: ExtensionLogEntry[];
  /** The first snapshot has arrived. */
  loaded: boolean;
  /** Clears the view only: afterwards only newer entries are shown. Does not affect Main's buffer or log files. */
  clear(): void;
}

export interface ExtensionLogsPaneProps {
  /** The tab is visible (sidebar expanded and it is the current tab): scroll to the bottom on demand only while visible. */
  visible: boolean;
}
