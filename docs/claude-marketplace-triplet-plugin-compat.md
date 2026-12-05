# Claude Marketplace Triplet Plugin Compatibility Verification Spec

## Background

After `docs/hooks-implementation-analysis.md`, we need to keep verifying plugins in the Claude Code marketplace
that contain **skills, commands and MCP servers** at once, confirming whether Spark's current plugin discovery, install,
runtime projection and downstream skill/command/MCP adapters are fully compatible.

This round only verifies low-risk resource projection: no real MCP server is started, no command executed, no hook run.

## Sample Source

Samples come from the `claude-plugins-official` marketplace manifest already cached by the local Claude CLI:

```text
~/.claude/plugins/marketplaces/claude-plugins-official/.claude-plugin/marketplace.json
```

Selection method: read the marketplace entry's GitHub `tree`, and confirm the plugin root directory contains all of:

- `skills/*/SKILL.md`
- `commands/*.md`
- the MCP config pointed to by `.mcp.json` or manifest `mcpServers`

The fixed 10 samples are as follows:

| Plugin | source shape | skills | commands | MCP |
| --- | --- | ---: | ---: | --- |
| `appwrite` | repo root | 11 | 2 | `.mcp.json` |
| `aws-agents-for-devsecops` | `git-subdir` | 13 | 9 | `.mcp.json` |
| `bigdata-com` | `git-subdir` | 1 | 27 | `.mcp.json` |
| `cloudflare` | repo root | 11 | 2 | `.mcp.json` |
| `confidence` | repo root | 11 | 5 | `.mcp.json` |
| `convex` | repo root + manifest paths | 2 | 1 | `.mcp.json` |
| `dominodatalab` | repo root | 23 | 4 | `.mcp.json` |
| `fiftyone` | repo root | 16 | 2 | `.mcp.json` |
| `legalzoom` | `git-subdir` | 1 | 1 | `.mcp.json` |
| `logfire` | `git-subdir` | 3 | 4 | `.mcp.json` / `mcp.json` |

Backup samples: `mercadopago`, `nimble`, `notion`.

## Local Test Strategy

Add offline fixture tests at the adapter layer, not depending on the network and not reading the real marketplace cache:

1. Build a marketplace manifest in a temp directory containing the 10 plugins above.
2. Write `.claude-plugin/plugin.json`, `skills/`, `commands/`, `.mcp.json` for each plugin.
3. Simulate marketplace install via `addMarketplace()` + `installMarketplacePlugin()`.
4. Enable the 10 plugins via `createNodePluginAdapter().discoverPlugins()`.
5. Verify the plugin-layer output:
   - All 10 plugins are enabled.
   - Each plugin has `skillRoots`, `commandRoots`, `mcpServers`.
   - MCP server keys are namespaced as `plugin:<plugin-name>:<server-name>`.
6. Continue by calling downstream adapters to verify:
   - `createNodeSkillAdapter().discoverSkills({ roots })` can discover each plugin's skill.
   - `createNodeCustomCommandAdapter().discoverCommands({ roots })` can discover each plugin's command.

## Compatibility Criteria

Considered compatible:

- `.claude-plugin/plugin.json` is readable.
- The default `skills/` / `commands/` directories can be projected to runtime roots.
- The manifest path forms (e.g. `skills: "./skills/"`, `commands: "./commands/"`,
  `mcpServers: "./.mcp.json"`) can be projected.
- `.mcp.json` can be read and converted to Spark `McpServerConfig`.
- Variables such as `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_PLUGIN_DATA}`, `${SPARK_PROJECT_DIR}`
  in MCP env can be substituted.

Considered incompatible or needing separate diagnosis:

- With only a root-directory `mcp.json` and the manifest not pointing to it via `mcpServers`, Spark currently does not read it automatically.
- Whether a real MCP server can start is outside this round's test scope; this round only verifies config projection.

## skills Field Semantics (off-by-one-directory issue fixed)

The plugin manifest `skills` supports a string or an array of paths. When declared explicitly, only the declared paths are used; an empty array
means load no skills; the default `skills/` is used only when the field is undeclared. A path may point to a single skill or
a skill collection, handled by the shared scan rules (`apps/spark-cli/packages/adapters/src/skills/scan.ts`):

- When the skill root itself has a loadable `SKILL.md`, only it is loaded and subdirectories are no longer enumerated; to use other skills in it
  a separate path must be declared. User-level and project-level skill scans are not affected by this rule;
- When it has no loadable `SKILL.md` of its own, scan one level of subdirectories as a collection; a subdirectory hit
  must verify that `SKILL.md` really exists, so category directories (such as `skills/engineering/`) are not miscounted;
- When multiple declared roots hit the same `SKILL.md`, dedupe by file path, so counts and discovery results do not double;
- When a manifest-declared skills path scans to 0 skills, emit a `plugin_skill_root_empty`
  warning diagnostic (the declared path goes in the message; the protocol wire schema carries no path field), shown in the plugin
  detail page's 「警告」 (Warnings) area, no longer silent. The message distinguishes reasons: `does not exist` (the manifest
  is misconfigured, recognizing only ENOENT/ENOTDIR) and `does not contain any skills` (empty content, including
  the case of scanning empty after links were securely rejected).
- Trust boundary: plugin content is untrusted, and plugin-scope scans **never follow symlinks at all** (including Windows
  junctions) - all three granularities, root itself, subdirectory candidates and `SKILL.md` file, reject links; directory-level
  escape (`skills/evil-link -> ../../outside`) and file-level escape (`SKILL.md -> ~/.aws/
  credentials`) are blocked by the same standard; rejecting links means no escape, without depending on judging where a link points (no cross-drive
  `relative` predicate, no platform branch). Component enumeration (`collectSkillComponents`) applies the same rule to the plugin root
  unconditionally, regardless of whether the manifest parsed successfully. The lexical defense (`resolveInside`
  rejecting absolute paths and `..` traversal) stays in effect. User-level skill roots (symlink import of `~/.spark/skills`
  is a supported feature) keep following by default, with behavior unchanged.

## 验证命令

```bash
pnpm --filter @spark/adapters test plugins
pnpm typecheck
pnpm lint
```
