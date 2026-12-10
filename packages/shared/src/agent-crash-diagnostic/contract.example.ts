import { parseAgentProcessExitDiagnostic, type AgentCrashDiagnostic } from "./contract.js";

// Windows system committable memory exhausted: the exit code decides the cause directly, and stderr is kept only in errorStack.
export const nativeOutOfMemoryExample: AgentCrashDiagnostic = parseAgentProcessExitDiagnostic({
  exitCode: 0xe0000008,
  signal: null,
  stderrTail: ["    server: 'example',", "  responseStatus: 429,", "}"],
  workspacePath: "/Users/dev/project",
});
