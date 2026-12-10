# 09: Subagent Category and New Sync Channel

Status: done

**Parent:** [Data sync: push local config to remote devices](../../remote/data-sync.md)

**What to build:** The user can push this machine's User-level subagents to a remote from the data sync dialog and see a subagent row in the overview. Subagents align by name and push as original files, so model, tools, skills, memory and all other fields are preserved as-is. This ticket also adds a sync channel uniformly covering subagents, commands and hooks, for tickets 10 and 11 to reuse.

**Blocked by:** [04: Tracer: data sync page and skill push](04-data-sync-page-skill-push.md)

## Acceptance criteria

- [x] The new sync channel is implemented in the spec's unified shape, distinguishing subagents, commands and hooks by category, registered on both the local and remote Host.
- [x] The new channel joins the remote workspace RPC contract, the source-settings service set and the remote bundle deploy check marker; it does **not** join the mobile remote whitelist.
- [x] Source and target each resolve the user subagent directory by their own storage root; the two ends' storage directory configs may differ.
- [x] The alignment key is name (lowercased), not the filename; syncing copies file bytes as-is, not through the form save API.
- [x] The hash is computed after this end finishes the markdown migration, avoiding false mismatches from migration.
- [x] Disabled state: new items carry the source's disabled state, updated items keep the target's disabled state. Model overrides of built-in agents and plugin agents are not synced.
- [x] Updates are atomic replaces of the actual file matching that name on the target; nothing is written on an `expectedTargetHash` conflict.
- [x] Refresh the remote's subagent list after pushing.
- [x] Chinese and English copy complete.
- [x] Tests before code changes.

## Verification

- Seam 1: two temp HOMEs with different storage directory configs; unknown frontmatter fields preserved after push; disabled-state rules; conflict handling.
- Host unit tests: the new channel appears in the RPC contract and source-settings service set, and is rejected when a mobile attachment calls it.
- Seam 3: push a subagent with model and tool config, asserting on the remote that file bytes match the local ones.
