// The control message protocol between scheduler(utilityProcess) and main. Both ends are Electron-side, over parentPort.postMessage.
// Unlike the host<->main CronRun/CronRunResult (see @spark/shared channels + validation):
// this layer is a private channel between main and the "resident cron scheduler process"; main translates dispatch requests into CronRun and forwards to the host.
import type { ModelSelection, NodeSelfResourceSample } from "@spark/shared";

/** scheduler → main */
export type SchedulerToMainMessage =
  | {
      type: "cron-dispatch-request";
      automationId: string;
      runId: string;
      prompt: string;
      targetTaskId?: string;
      modelSelection?: ModelSelection;
      mode?: string;
      workspacePath: string;
      workspaceIdentity?: string;
      projectId?: string | null;
      hostId?: string;
      additionalDirectories?: string[];
    }
  | {
      // Off-peak task dispatch: independent of the cron message pair. A first run carries no conversationId/sessionId;
      // the host createTask creates a new session; a continuation/interruption recovery carries both to resume the same conversation.
      type: "offpeak-dispatch-request";
      offPeakTaskId: string;
      prompt: string;
      permissionMode: string;
      modelSelection: ModelSelection;
      conversationId?: string;
      sessionId?: string;
      serverTicketId?: string;
      workspacePath: string;
      workspaceIdentity?: string;
      projectId?: string | null;
      hostId?: string;
      additionalDirectories?: string[];
    }
  | {
      type: "scheduler-log";
      level: "info" | "warn" | "error";
      message: string;
    }
  | {
      // Off-peak task running-count changes -> main uses it plus the keepAwakeWhileRunning setting
      // to decide powerSaveBlocker. The current value is reported after every tick (idempotent).
      type: "offpeak-active-count";
      count: number;
    }
  | {
      // The scheduler process's self-sampled reading every 60 seconds.
      // main takes only its heap as the scheduler role event's heap dimension; CPU and RSS still defer to getAppMetrics.
      type: "scheduler-resource-sample";
      sample: NodeSelfResourceSample;
    };

/** main → scheduler */
export type MainToSchedulerMessage =
  | {
      type: "cron-dispatch-result";
      runId: string;
      ok: boolean;
      taskId?: string;
      sessionId?: string;
      error?: string;
      failureKind?: "transient" | "permanent";
    }
  | {
      // The off-peak task dispatch result; a late result settles by offPeakTaskId alone (no inFlight context needed; idempotent).
      type: "offpeak-dispatch-result";
      offPeakTaskId: string;
      ok: boolean;
      lifecycleManaged?: true;
      conversationId?: string;
      sessionId?: string;
      error?: string;
      failureKind?: "transient" | "permanent";
    }
  | {
      // main tells the scheduler to wind down gracefully before exit (release claims, close the database).
      type: "scheduler-dispose";
    }
  | {
      // A manual run is committed; trigger a tick immediately; automationId is only for log correlation.
      type: "scheduler-wake";
      automationId: string;
    };
