import type {
  IPlatformService,
  UserInfo,
  WebRemoteControlMobileNavigationIntent,
  WebRemoteControlMobileTaskView,
  WebRemoteControlTaskTarget,
  WebRemoteControlWorkspaceListResult,
  WebRemoteControlWorkspaceSwitchOptions,
} from "@spark/shared";
import type { IServiceAccessor } from "@spark/services";
import type { ReactNode } from "react";
import type { CreateTaskOptions, CreateTaskRequest } from "@/app-shell/types.js";
import type { SettingsShareTaskTarget } from "@/conversation-share-interaction/SettingsShareManagement.js";

export type WebRemoteControlTerminalTransportState =
  | "idle"
  | "connecting"
  | "authenticating"
  | "waiting"
  | "paired"
  | "reconnecting"
  | "suspended"
  | "kicked"
  | "error";

export interface WebRemoteControlWorkspaceSwitcherApi {
  /** Account-level device navigation is injected by the Web entry, and is not accessed through the workspace bridge/RPC. */
  deviceNavigation?: {
    deviceName?: string;
    /** The target computer's platform (darwin / win32 / linux), from the device record remembered locally, used only to display an icon. */
    devicePlatform?: string;
    chooseOtherDevice(): void;
  };
  listWorkspaces(): Promise<WebRemoteControlWorkspaceListResult>;
  openProjectDraft?(request: CreateTaskOptions): Promise<void>;
  onWorkspaceListUpdated?(
    listener: (result: WebRemoteControlWorkspaceListResult) => void,
  ): () => void;
  switchWorkspace(
    workspaceKey: string,
    options?: WebRemoteControlWorkspaceSwitchOptions,
  ): Promise<void>;
  /** The phone project sidebar confirms that the user viewed an unread task within the current bridge; the desktop task selection chain does not use it. */
  markTaskRead?(task: WebRemoteControlTaskTarget): Promise<void>;
  updateMobileViewState?(workspaceKey: string, taskId?: string): Promise<void>;
  /** Reports only the task actually displayed in the foreground; connection generation and bridge verification are the responsibility of Web/Main. */
  updateMobileTaskView?(view: WebRemoteControlMobileTaskView | null): Promise<void>;
  reconnectWorkspace?(workspaceKey: string): Promise<void>;
  startDraft?(
    workspaceKey: string,
    options?: { mobileNavigationIntent?: WebRemoteControlMobileNavigationIntent },
  ): Promise<void>;
}

export interface RootProps {
  services: IServiceAccessor;
  platform: IPlatformService;
  /** If passed in from the main process, skip the project selection page */
  initialWorkspaceAbsPath?: string;
  /** The display category of an app-owned workspace; defaults to a real project. */
  initialWorkspacePurpose?: import("@spark/shared").WorkspacePurpose;
  /** The local workspace precisely active at desktop startup is unavailable; used only for this renderer lifecycle. */
  unavailableWorkspacePath?: string;
  /** The identity isolation key of the initial workspace; a remote workspace needs to pass it through */
  initialWorkspaceIdentity?: string;
  /** The task to open initially; passed through when entering from the global task list */
  initialTaskId?: string;
  /** After phone directory admission completes, receives the project and input draft before prewarm. */
  initialTaskDraft?: CreateTaskOptions;
  /** The stable identity of this client's connection target; phone cross-device switching must isolate drafts and Recent. */
  composerClientNamespace?: string;
  terminalOwnerId?: string;
  /** The Electron renderer passes true, to enable the custom-drawn title bar */
  isDesktop?: boolean;
  /** The macOS desktop needs to reserve a safe area for the traffic-light buttons */
  isMacDesktop?: boolean;
  /** Windows desktop needs to show more accurate Explorer copy */
  isWindowsDesktop?: boolean;
  /** Whether to restore the tabs from the last close; true for the first window, false for new windows */
  restoreSession?: boolean;
  /** Whether access to the local settings service is allowed; false for remote windows */
  supportsSettings?: boolean;
  /** Whether switching/opening a new workspace is allowed in the current shell */
  allowOpenWorkspace?: boolean;
  /** Whether to prefer the server-side directory browser; Web ordinary mode cannot rely on the system directory picker */
  preferDirectoryBrowser?: boolean;
  /** Whether the Electron embedded-browser side pane is supported; by default only desktop supports it */
  supportsEmbeddedBrowser?: boolean;
  /** Whether to enable remote workspace capability; Web ordinary mode supports only local server workspaces for now */
  allowRemoteWorkspace?: boolean;
  /** The switch entry for opened workspaces in Web remote control mode */
  webRemoteControlWorkspaceSwitcher?: WebRemoteControlWorkspaceSwitcherApi;
  /** The one-time mobile landing point after a Web remote control click on a task across workspaces */
  initialSidebarFileTreeOpen?: boolean;
  initialWebRemoteControlMobileNavigationIntent?: WebRemoteControlMobileNavigationIntent;
  /** The Web remote control phone relay terminal transport state, used for a light recovery hint after entering the page */
  webRemoteControlTerminalTransportState?: WebRemoteControlTerminalTransportState;
  /** The entry loading kept showing before the phone Web remote control initial workspace is injected; not used on desktop */
  initialWorkspaceLoadingFallback?: ReactNode;
  /** The Web remote control entry capability switch; enabled only in development by default */
  webRemoteControlFeatureEnabled?: boolean;
  /** Gray release of the Assistant code-comment card; off by default, and when off the original directive is kept. */
  assistantCodeCommentCardsEnabled?: boolean;
}

export interface WorkspaceSettingsLayerProps {
  workspaceScopedServices?: IServiceAccessor;
  isDesktop?: boolean;
  isMacDesktop?: boolean;
  isWindowsDesktop?: boolean;
  isWebRemoteControl?: boolean;
  windowsWindowControlsRightPaddingPx?: number;
  captionWorkspacePath?: string | null;
  onBack?: () => void;
  /** Settings page share management "Go to conversation"; uses the same navigation entry as the Root-level SettingsPage. */
  onOpenTask?: (target: SettingsShareTaskTarget) => void;
  onCreateTask?: (request?: CreateTaskRequest) => void;
  onOpenWorkspace?: () => void;
  onOpenRemoteWorkspace?: () => void;
  allowOpenWorkspace?: RootProps["allowOpenWorkspace"];
  onLogin?: () => void;
  onLogout?: () => void;
  user?: UserInfo | null;
}
