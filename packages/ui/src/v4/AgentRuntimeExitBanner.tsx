import { memo, useCallback, useEffect, useState } from "react";
import type { SparkAgentRuntimeExitedEvent } from "@spark/services";
import { resolveWorkspaceKey } from "@spark/shared";
import { useServices } from "@/hooks/useServices.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";

/**
 * The most recent unexpected exit of the current workspace's background runtime (app-server).
 *
 * Display only: when the process crashes the CLI has no time to write a terminal state, and the wrap-up of turns and subagents is given by the reconnected CLI's projection
 * (apps/spark-cli/docs/design/v2/tool/07-subagent.md "Agents left over by the previous generation runtime"); here the session
 * state is not rewritten, and the user is only told what happened. The phone remote control's service surface has no such event and does not show it.
 */
export function useAgentRuntimeExitNotice(target: {
  workspacePath: string;
  workspaceIdentity?: string;
}): { exit: SparkAgentRuntimeExitedEvent | null; dismiss: () => void } {
  const { sparkAgentService } = useServices();
  const [exit, setExit] = useState<SparkAgentRuntimeExitedEvent | null>(null);
  // The same convention as when services publish events: identity first, otherwise path.
  const workspaceKey = resolveWorkspaceKey(target);
  useEffect(() => {
    setExit(null);
    const subscription = sparkAgentService.onAgentRuntimeExited?.((event) => {
      if (event.workspaceKey === workspaceKey) setExit(event);
    });
    return () => subscription?.dispose();
  }, [workspaceKey, sparkAgentService]);
  const dismiss = useCallback(() => setExit(null), []);
  return { exit, dismiss };
}

export interface AgentRuntimeExitBannerProps {
  exit: SparkAgentRuntimeExitedEvent;
  onDismiss: () => void;
}

/**
 * The same kind of non-blocking hint as PendingCommandRecoveryBanner, only stating the reason. When reconnection fails the pane is replaced by the subscription error panel,
 * and the banner shows along with it; "Reconnect" uses the button on the error panel, and no second one is placed here.
 */
export const AgentRuntimeExitBanner = memo(function AgentRuntimeExitBanner({
  exit,
  onDismiss,
}: AgentRuntimeExitBannerProps) {
  const { intl } = useSparkIntl();
  return (
    <div
      role="status"
      data-testid="agent-runtime-exit-banner"
      data-exit-cause={exit.cause ?? "unknown"}
      className="mb-3 flex w-full shrink-0 flex-wrap items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-ui-base text-foreground backdrop-blur-md"
    >
      <p className="min-w-0 flex-1">
        {intl.formatMessage({
          id:
            exit.cause === "native_out_of_memory"
              ? "chat.runtimeExit.outOfMemory"
              : "chat.runtimeExit.generic",
        })}
      </p>
      <button
        type="button"
        className="shrink-0 rounded-md px-2 py-1 text-foreground-subtle hover:bg-hover"
        onClick={onDismiss}
      >
        {intl.formatMessage({ id: "chat.runtimeExit.dismiss" })}
      </button>
    </div>
  );
});
