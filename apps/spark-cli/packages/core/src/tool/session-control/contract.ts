import type {
  AppSessionControl,
  AppSessionTrustedContext,
  CliSessionControl,
  CliTrustedContext,
} from "@spark/session-control/contracts";
import type { SessionTaskType } from "@spark/contracts";

export function sessionControlForRuntime(
  binding: SessionControlBinding | undefined,
  taskType: SessionTaskType | undefined,
  sessionId: string,
): SessionControlBinding | undefined {
  // Not every taskType child-session kind uses runtimeScope=subagent; registration and execution must settle at the same entry.
  if (
    taskType !== undefined &&
    taskType !== "interactive" &&
    taskType !== "fork" &&
    taskType !== "workflow_parent"
  )
    return undefined;
  if (binding?.context().rootSession.sessionId !== sessionId) return undefined;
  return binding;
}

/** Startup assembly binds source and permissions; tool JSON cannot choose a surface or reconstruct the caller.*/
export type SessionControlBinding =
  | { kind: "cli"; control: CliSessionControl; context(): CliTrustedContext }
  // Model tools construct only session-kind callers (with a root session); client-kind callers are constructed only by the App Host.
  | { kind: "app"; control: AppSessionControl; context(): AppSessionTrustedContext };
