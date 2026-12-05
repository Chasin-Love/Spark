import type {
  BackgroundExecutionSnapshot,
  BackgroundExecutionStartResult,
  ExecutionPort,
  ExecutionRequest,
  ExecutionResult,
  ExecutionRunOptions,
} from "@spark/contracts";

export type BashBackgroundLifecycleMode = "explicit" | "auto_on_timeout";

export type BashBackgroundLifecycleResult =
  | {
      kind: "foreground";
      result: ExecutionResult;
    }
  | {
      kind: "backgrounded";
      task: BackgroundExecutionStartResult;
    };

export interface BashBackgroundLifecycleExecutionPort extends ExecutionPort {
  runBashWithBackgroundLifecycle(
    request: ExecutionRequest,
    lifecycle: { mode: BashBackgroundLifecycleMode },
    options?: ExecutionRunOptions,
  ): Promise<BashBackgroundLifecycleResult>;
}

export function supportsBashBackgroundLifecycle(
  executionPort: ExecutionPort,
): executionPort is BashBackgroundLifecycleExecutionPort {
  return (
    typeof (executionPort as Partial<BashBackgroundLifecycleExecutionPort>)
      .runBashWithBackgroundLifecycle === "function"
  );
}

/**
 * Background task terminal-state waiting: like the background lifecycle above, outside the ExecutionPort interface,
 * probed by duck-typing through the executor's background tracking. Without this capability, tracking falls back to 1-second polling.
 */
export interface BackgroundTaskWaiterExecutionPort extends ExecutionPort {
  waitForBackgroundTask(
    taskId: string,
    options?: { signal?: AbortSignal },
  ): Promise<BackgroundExecutionSnapshot | undefined>;
}

export function supportsBackgroundTaskWaiter(
  executionPort: ExecutionPort,
): executionPort is BackgroundTaskWaiterExecutionPort {
  return (
    typeof (executionPort as Partial<BackgroundTaskWaiterExecutionPort>).waitForBackgroundTask ===
    "function"
  );
}
