# 12: Subagent Dependency Hints

Status: done

**Parent:** [Data sync: push local config to remote devices](../../remote/data-sync.md)

**What to build:** In the subagent category, if an MCP server or skill a subagent references exists locally but not on the remote, the inline note flags the missing item, e.g. "远端缺少 MCP：github" ("Remote missing MCP: github"), "远端缺少技能：code-review" ("Remote missing skill: code-review"). The user can then push the dependency first in the same dialog. The hint does not block the push; after the dependency push completes, the hint disappears on the next comparison.

**Blocked by:** [06: MCP server category](06-mcp-category.md), [09: Subagent category and new sync channel](09-subagent-category-sync-channel.md)

## Acceptance criteria

- [x] Dependencies come from the subagent's `mcpServers` and `skills` fields, only the runtime-supported string-name form; the object form is not a dependency.
- [x] Existence on each end comes from the local and target lists of the MCP and skill categories in the same dialog, with no new RPC. Matching follows each category's own alignment rule, i.e. lowercased names.
- [x] The hint only shows when the dependency exists in the local category list and not in the target list; built-in skills and plugin-provided skills / MCPs never hint. When a category's local or target list is not ready or failed to load, that category's dependencies are not judged.
- [x] Missing items go in the inline note; multiple missing items merge into one line; row state and default checks are unaffected.
- [x] After an MCP or skill push completes, the subagent category recomputes hints from the latest target list.
- [x] Chinese and English copy complete.
- [x] Tests before code changes.

## Verification

- Seam 2: inject subagents with dependencies plus different local / target MCP / skill lists, and assert the hint copy; dependencies absent from the local list do not hint; the hint disappears after pushing the dependency; the hint does not affect checks.

## Comments

- 2026-10-17 follow-up change 12b (decisions.md item 21): the original implementation only looked at the target list, so built-in skills and plugin-provided skills / MCPs were falsely reported as "远端缺少" ("missing on remote"). Changed to hinting only when the local list has it and the remote list does not; when either list is not ready, that category is not judged.
