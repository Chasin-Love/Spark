# 06: MCP server category

Status: done

**Parent:** [Data sync: push local config to a remote device](../../remote/data-sync.md)

**What to build:** the data sync dialog gains an "MCP servers" category and its overview rows. The user can push the local "effective user MCP" to the remote:

- Before pushing, local home paths in the `args` of filesystem-type MCPs are rewritten to the remote home path. Comparison also happens after rewriting, so filesystem-type MCPs are not misjudged as inconsistent over path differences.
- A newly created server carries the local enabled state; when updating an existing server, the remote enabled state is kept.
- env and headers are written to the remote config file as-is. MCP OAuth tokens are not synced; the remote needs re-authorization.
- If the remote currently only uses the `~/.agents/mcp.json` compatibility config, this category cannot be pushed at all, with the reason stated.

**Blocked by:** [04: Tracer: data sync page and skill push](04-data-sync-page-skill-push.md)

## Acceptance criteria

- [x] The MCP sync service extends the unified shape: `list`, `contentHashes`, `checkWriteAccess`, `export`, `import` (per-item `createOnly` / `overwrite`, with `expectedTargetHash`).
- [x] The alignment key is the server name: lowercased for comparison, original case kept on write.
- [x] Before comparison, the source config gets target-side path rewriting, then the normalized JSON is compared; comparison excludes `enabled` and the legacy `enable` field.
- [x] The home rewrite scope stays as is: only the `args` of filesystem-type stdio MCPs are rewritten, never other MCPs' args, env or cwd. Home rewriting happens no matter which entry opens the dialog.
- [x] The import parameters are renamed `sourceHomeDir`, `sourceWorkspacePath`, `targetWorkspacePath`. This ticket only does home rewriting; workspace rewriting lands in 14.
- [x] Rewriting joins paths in the target path style (POSIX / Windows).
- [x] On update, only the selected servers are replaced, keeping the remote enabled state and other fields; writes follow the existing strict read, atomic write and 0600 permissions.
- [x] When the remote `.spark` has no servers and the effective one is `~/.agents/mcp.json`, every row of this category is unselectable, with the reason "the remote uses the ~/.agents compatibility config; pushing would invalidate it".
- [x] Refresh the remote MCP list after pushing.
- [x] Chinese and English copy are both complete.
- [x] The main-process MCP settings page writers (`writeZCodeServersToFile`, `writeServerEnabledToFile`, `cleanupLegacyMcpEnabledOverride` in `packages/desktop/src/main/mcpUserDirectory/index.ts`) changed to strict read + re-read before write + atomic replace (0600); on a corrupted file, the write is refused with bytes unchanged. A separate fix commit.
- [x] Tests added before code changes.

## Verification

- Seam 1: comparison after path rewriting (including a Windows source to a POSIX target), no field rewriting for non-filesystem MCPs, create carrying the enabled state, update keeping the target enabled state, disabled when the remote only has `.agents`, write refusal on a corrupted remote config, and `expectedTargetHash` conflict.
- Seam 2: overview row and category row states, and the display of a fully disabled category.
- Seam 3: push one stdio MCP and one filesystem MCP; assert the content and path rewriting in the remote config file.
