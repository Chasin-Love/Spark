/**
 * The phone remote control contract for pinning/archiving tasks and creating local projects.
 *
 * Since 3.16 the task list is read by the phone through RPC `project.readTree`, and L2 carries only "action request + reply";
 * actions run inside the desktop Renderer along the same controller path as the sidebar, and changes are driven by the existing `state:projects`
 * broadcast making the phone re-read, avoiding another copy of the task snapshot on L2.
 */

/** The limit for Main to wait for the Renderer to run a phone action; creating a project includes directory creation and project registration, so 30s is used as a fallback. */
export const WEB_REMOTE_CONTROL_RENDERER_ACTION_TIMEOUT_MS = 30_000;

/** The fixed root directory for projects the phone creates locally (relative to the user home directory), the same as the desktop scratch workspace. */
export const WEB_REMOTE_CONTROL_LOCAL_PROJECT_ROOT_DIR = "SparkProject";

export interface WebRemoteControlWorkspaceCreateRequestPayload {
  zcode_type: "workspace-create-request";
  requestId: string;
  /** The project directory name: non-empty after trimming leading and trailing whitespace, and containing no `/` or `\`. A directory with the same name is reused directly. */
  name: string;
}

export type WebRemoteControlWorkspaceCreateResponsePayload =
  | {
      zcode_type: "workspace-create-response";
      requestId: string;
      success: true;
      workspacePath: string;
      workspaceKey: string;
      /** The project created or reused; the phone can open it directly with workspace-bridge-open.project. */
      projectId?: string;
      hostId?: string;
    }
  | {
      zcode_type: "workspace-create-response";
      requestId: string;
      success: false;
      error: string;
    };

export interface WebRemoteControlTaskPinRequestPayload {
  zcode_type: "task-pin-request";
  requestId: string;
  taskId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  pinned: boolean;
}

export type WebRemoteControlTaskPinResponsePayload =
  | {
      zcode_type: "task-pin-response";
      requestId: string;
      taskId: string;
      success: true;
      pinned: boolean;
    }
  | {
      zcode_type: "task-pin-response";
      requestId: string;
      taskId: string;
      success: false;
      error: string;
    };

export interface WebRemoteControlTaskArchiveRequestPayload {
  zcode_type: "task-archive-request";
  requestId: string;
  taskId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  /** true = archive, false = unarchive; absent is treated as archive (compatible with old phones that only send archive). */
  archived?: boolean;
}

export type WebRemoteControlTaskArchiveResponsePayload =
  | {
      zcode_type: "task-archive-response";
      requestId: string;
      taskId: string;
      success: true;
      /** Echoes the archive state that took effect this time. */
      archived: boolean;
    }
  | {
      zcode_type: "task-archive-response";
      requestId: string;
      taskId: string;
      success: false;
      error: string;
    };

export type WebRemoteControlActionPayload =
  | WebRemoteControlWorkspaceCreateRequestPayload
  | WebRemoteControlWorkspaceCreateResponsePayload
  | WebRemoteControlTaskPinRequestPayload
  | WebRemoteControlTaskPinResponsePayload
  | WebRemoteControlTaskArchiveRequestPayload
  | WebRemoteControlTaskArchiveResponsePayload;

/** Main -> Renderer: phone actions all go through one IPC, distinguished by kind, so that each action does not lay its own channel. */
export type WebRemoteControlRendererActionRequest =
  | {
      requestId: string;
      kind: "task-pin";
      taskId: string;
      workspacePath: string;
      workspaceIdentity?: string;
      pinned: boolean;
    }
  | {
      requestId: string;
      kind: "task-archive";
      taskId: string;
      workspacePath: string;
      workspaceIdentity?: string;
      archived: boolean;
    }
  | {
      requestId: string;
      kind: "workspace-create";
      name: string;
    };

export type WebRemoteControlRendererActionResult =
  | {
      requestId: string;
      success: true;
      /** Returned only by workspace-create. */
      workspacePath?: string;
      projectId?: string;
      hostId?: string;
    }
  | {
      requestId: string;
      success: false;
      error: string;
    };

/** The same rule as the desktop scratch workspace; the phone request is validated first in Main, and an illegal name does not enter the Renderer. */
export function normalizeWebRemoteControlWorkspaceName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("Workspace name is required.");
  if (/[\\/]/.test(trimmed)) throw new Error("Workspace name cannot contain path separators.");
  if (trimmed === "." || trimmed === "..") throw new Error("Workspace name is invalid.");
  return trimmed;
}

/**
 * An unrecognized request-type payload needs an app-error reply, so old and new versions can degrade to each other.
 * Only "a string zcode_type + a non-empty requestId + ending with -request" is recognized; responses/pushes/garbage data are still silently dropped,
 * to avoid both ends answering each other's unknown replies with errors and forming a loop.
 */
export function resolveUnrecognizedWebRemoteControlRequest(
  value: unknown,
): { requestId: string; zcodeType: string } | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const zcodeType = record.zcode_type;
  const requestId = record.requestId;
  if (typeof zcodeType !== "string" || !zcodeType.endsWith("-request")) return null;
  if (typeof requestId !== "string" || !requestId.trim()) return null;
  return { requestId, zcodeType };
}
