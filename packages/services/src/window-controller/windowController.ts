import type {
  V4SessionDeletionPreview,
  V4SessionDeletionPreviewBatchResult,
  V4SessionDeletionResult,
} from "@spark/shared/zcode-protocol-v4";
import type { Event } from "@spark/rpc";
import { isProxyMethodNotFoundError } from "@spark/rpc";
import { ServiceChannels } from "@spark/shared";
import type { SparkTaskMeta } from "@spark/shared";
import type {
  ControllerResyncParams,
  ControllerResyncResult,
  ControllerSubscribeParams,
  ControllerSubscribeResult,
  ControllerUnsubscribeParams,
  WindowHostControllerTaskFrame,
  WindowHostControllerTaskRow,
  WindowHostControllerWorkspaceFrame,
  WindowHostTaskAddress,
} from "@spark/shared/zcode-protocol-v4";
import { createServiceDescriptor } from "../descriptors.js";
import type { SparkArchivedTaskDeletionResult } from "#src/session/sparkTaskService.js";
import type {
  SparkTaskListItem,
  SparkTaskListQuery,
  SparkTaskListResult,
} from "../session/sparkTaskListTypes.js";

export type WindowHostControllerMutation =
  | { kind: "rename"; title: string }
  | { kind: "pin"; pinned: boolean }
  | { kind: "archive"; archived: boolean }
  | { kind: "delete" }
  | { kind: "delete-archived" }
  | { kind: "mark-read"; expectedUnreadAt?: number }
  | { kind: "mark-unread" }
  | { kind: "open" }
  | { kind: "resume" };

export type WindowHostControllerTaskListItem = SparkTaskListItem & {
  sourceServerId?: string;
  serverDisplayName?: string;
  remoteSessionId?: string;
  sourceAvailability: "online" | "offline";
  liveStatus: WindowHostControllerTaskRow["liveStatus"];
  activity?: WindowHostControllerTaskRow["activity"];
};

export interface WindowHostControllerTaskListResult extends Omit<SparkTaskListResult, "items"> {
  items: WindowHostControllerTaskListItem[];
}

export type WindowHostControllerFrame =
  | WindowHostControllerTaskFrame
  | WindowHostControllerWorkspaceFrame;

/** Real-time send only; list snapshots and resyncs must not replay a completion reminder. */
export interface WindowHostTaskUnreadSignal {
  address: WindowHostTaskAddress;
  updatedAt: number;
  status: "completed" | "error";
}

/** Archiving is sent in real time only; permanent deletion can be re-issued from a persisted credential, and the render layer idempotently cleans the offline cache and side pane. */
export interface WindowHostTasksRemovedSignal {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  taskIds: string[];
  permanentlyDeleted?: boolean;
}

/** Display-order key for desktop sidebar projects, the same as the sidebar preference's (hostId, projectId). */
export interface ProjectDisplayOrderKey {
  hostId: string;
  projectId: string;
}

/**
 * The window-level Controller service carries only list projection and cross-source routing.
 * conversation/file/git/terminal are still provided by the scoped facade corresponding to the attachment.
 */
export interface IWindowControllerService {
  previewArchivedTaskDeletion(params: {
    address: WindowHostTaskAddress;
  }): Promise<V4SessionDeletionPreview>;
  /** Precheck of a batch of addresses, results in order; grouped by original source, one batch RPC per group, and a single-item failure is recorded only on that item. */
  previewArchivedTaskDeletions(params: {
    addresses: WindowHostTaskAddress[];
  }): Promise<V4SessionDeletionPreviewBatchResult>;
  permanentlyDeleteArchivedTask(params: {
    address: WindowHostTaskAddress;
    revision: string;
    operationId: string;
  }): Promise<V4SessionDeletionResult>;
  deleteArchivedTask(params: { address: WindowHostTaskAddress }): Promise<boolean>;
  deleteArchivedTasks(params: {
    address: WindowHostTaskAddress;
    taskIds: string[];
  }): Promise<SparkArchivedTaskDeletionResult>;
  listTaskList(params: SparkTaskListQuery): Promise<WindowHostControllerTaskListResult>;
  /** Directly reads the owning owner's lightweight meta; the unread CAS must not use a list projection that may degrade to an old snapshot. */
  getTaskMeta(params: { address: WindowHostTaskAddress }): Promise<SparkTaskMeta | null>;
  mutateTask(params: {
    address: WindowHostTaskAddress;
    mutation: WindowHostControllerMutation;
  }): Promise<SparkTaskMeta | null>;
  subscribeControllerV4(params: ControllerSubscribeParams): Promise<ControllerSubscribeResult>;
  resyncControllerV4(params: ControllerResyncParams): Promise<ControllerResyncResult>;
  unsubscribeControllerV4(params: ControllerUnsubscribeParams): Promise<void>;
  onDynamicControllerFrame(): Event<WindowHostControllerFrame>;
  onDynamicTaskUnreadSignal(): Event<WindowHostTaskUnreadSignal>;
  onDynamicTasksRemovedSignal(): Event<WindowHostTasksRemovedSignal>;
  /**
   * The desktop renderer reports the project order actually displayed in the sidebar (pinned area first), used only for the phone project tree projection.
   * Takes effect only for the desktop attachment; a phone attachment call is a no-op; does not write the Host's projects.position.
   */
  setProjectDisplayOrder(params: { order: ProjectDisplayOrderKey[] }): Promise<void>;
}

export const IWindowControllerService = createServiceDescriptor<IWindowControllerService>(
  ServiceChannels.WindowController,
);

/**
 * Version-skew detection for batch precheck: an old Host / Source RPC proxy that does not recognize the batch method throws a fixed message.
 * The caller switches to calling the single-item precheck one by one on that basis.
 */
export function isArchivedTaskDeletionBatchUnsupported(error: unknown): boolean {
  return isProxyMethodNotFoundError(error, "previewArchivedTaskDeletions");
}
