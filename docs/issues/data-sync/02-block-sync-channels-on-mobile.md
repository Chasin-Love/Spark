# 02: Block sync channel calls on mobile

Status: done

**Parent:** [Data sync: push local config to remote devices](../../remote/data-sync.md)

**What to build:** Mobile remote control, through the desktop shared Host's attachment, must not be able to call the sync methods of the skills, MCP and plugin sync channels. Mobile has no sync UI anyway, but the import methods are still allowed at the RPC layer, and hiding them in the UI alone cannot stop writes. The desktop settings page and remote sync are unaffected.

**Blocked by:** None (can start immediately).

## Acceptance criteria

- [x] The mobile `web-remote-replayable` attachment's RPC whitelist no longer contains the skills and plugin sync channels; calls get the existing timeout error of an unexposed channel.
- [x] The MCP sync channel stays in the mobile whitelist, allowed per method: only `loadMcpFromUserDirectory`, `saveMcpToUserDirectory` and `listWorkspaceMcpServerStatuses` (used by the mobile MCP settings page) pass; other methods (including future ones) return `feature_disabled`.
- [x] The desktop `desktop-continuous` attachment can still call every method of these three channels normally.
- [x] A comment at the whitelist policy explains why: mobile has no sync UI, so UI-only hiding cannot stop writes; the MCP channel mixes config methods, so it is allowed per method.
- [x] Mobile stream, snapshot, queue and identity boundaries are unchanged.
- [x] If runtime boundary or remote-control docs list this whitelist, update them in sync (after checking, only `docs/remote/data-sync.md` describes it).
- [x] Add tests before changing code.

## Verification

- Host unit tests (reusing the existing attachment RPC whitelist tests): the mobile attachment is rejected when calling the skills and plugin channels, MCP sync methods return `feature_disabled`, the three config methods work; the desktop attachment works everywhere.
- Existing mobile remote-control regression unit tests pass.
