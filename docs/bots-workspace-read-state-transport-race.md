# Bot Workspace State Read vs Agent Restart Race

## Problem

When a Bot handles a workspace switch or reads workspace config, it goes through Spark Protocol's
`workspace/readState` to read model and mode state. After the call has acquired a workspace client, if that
workspace happens to restart due to a config update, model switch or process lifecycle change, the old client's stdio
transport closes before the request is sent, ultimately returning to the user
`Forge agent stdio transport is closed`。

## Semantics

- `workspace/readState` is a read-only request; on a transport-closed race it may re-acquire the current workspace
  client and retry once.
- The retry must re-acquire the current Environment's client and wait for that Environment's Provider Registry readiness
  before running `workspace/readState`; the Registry or credentials must not be re-pushed from Desktop.
- Only retry the explicit transport-closed error; do not extend to non-idempotent requests like creating a session or sending a prompt.
- Retry at most once; if the host has fully shut down or the new Agent is still unavailable, surface the second request's real error.
