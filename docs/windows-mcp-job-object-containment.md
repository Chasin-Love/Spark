# Windows MCP Job Object Process Containment (Prototype)

## Purpose

On Windows, create a dedicated Job Object for Spark's local stdio MCP root process and prefer terminating that Job when the MCP closes. This covers descendant processes the root created while contained, reducing leftover console processes after the Agent/MCP exits.

## Scope

- Only covers local stdio MCP started by the Agent-side `ProcessTreeStdioClientTransport`.
- macOS/Linux keep the existing process group cleanup logic unchanged.
- When Job Object creation or adding the PID fails, keep using the existing `taskkill /T /F` fallback path.
- This prototype attaches after the Node SDK has already created the root, so it cannot guarantee covering descendants created before the attach; fully covering all descendants still needs a native `CREATE_SUSPENDED → AssignProcessToJobObject → ResumeProcess` launcher later.

## Lifecycle Contract

```text
MCP start
  ├─ Non-Windows: existing process group path
  └─ Windows: SDK spawn root → try attach Job Object → on failure keep taskkill

MCP close
  ├─ Windows Job exists: TerminateJobObject + CloseHandle
  └─ SDK pipe/transport cleanup still runs afterwards; Job failure does not block the fallback
```

## Safety Boundaries

- Each MCP transport holds its own Job; no global Job, avoiding killing other workspaces or MCPs by mistake.
- Attach only by the transport's own root PID; no matching by process name or the global process table.
- All Windows API call failures degrade to the existing cleanup logic; non-Windows behavior unchanged.
- This prototype does not claim to eliminate the spawn/attach race; before productionizing, real Windows device tests must be added verifying descendants the root creates after attach terminate with the Job.
