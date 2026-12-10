# CLI Tool Visibility Denylist Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. This document also serves as the initial design spec of `--disallowedTools`; if the semantics change before implementation, update this document first and then change the code.

**Goal:** Add `--disallowedTools` / `--disallowed-tools <tools...>` to the `forge` CLI, letting the user remove the specified tool rules from the runtime tool pool in a single run, rather than only changing approval permissions.

**Architecture:** Add a runtime-scoped `toolDisallowlist`, parsed by the CLI and passed through to `AgentRuntimeConfig`. The built-in, MCP, embedded search and subagent child runtime all consume the same denylist when registering or deriving the tool set, ensuring a banned tool does not enter the provider-visible `tools[]` and does not stay in the local executable registry either.

**Tech Stack:** TypeScript, Node `parseArgs`, Vitest, forge-cli core runtime, built-in tool registry, MCP registry, subagent runtime。

## Global Constraints

- Write the spec first, then implement; this document is the initial spec of this feature.
- The semantics of `--disallowedTools` is removing tool exposure, and it does not reuse `permission.disallowedTools`.
- `--disallowed-tools` and `--disallowedTools` share one help entry, stating that the whole tool is removed from the available tool set of this prompt/TUI; examples use `"Bash Edit"` or `Bash,Edit`, to avoid implying support for matching by command content.
- `<tools...>` is variadic, and supports separation by commas or plain spaces outside parentheses. Rule strings such as `Bash(git *)` are accepted for compatibility, but filtering uses only the tool name before the parenthesis: this input removes the whole `Bash`, and does not limit only `git *`.
- The denylist applies only to this CLI runtime, and is not written into persisted configuration.
- The agent schema semantics are: an explicit `tools` replaces the default tool set; `disallowedTools` only removes from the default tool set, and when `tools` exists `disallowedTools` is ignored. The Spark CLI main session has no public `--tools` flag at this stage; when the internal `toolAllowlist` and the CLI `toolDisallowlist` both exist, deny wins, to avoid re-exposing a default tool denied by the CLI.
- It must cover both the headless prompt and TUI prompt creation chains.
- It must cover built-in tools, MCP tools, the embedded search branch and the subagent child runtime.
- The desktop/app-server/mobile remote protocols are not modified; this stage covers only the forge-cli runtime.
- After the change is done at least run the target tests; before merging run `pnpm typecheck` and `pnpm lint`.

---

## Terms and boundaries

- **permission denylist**: the existing `permission.disallowedTools`, meaning approval/execution permission rules. It is not equivalent to whether a tool appears in the model request.
- **visibility denylist**: the newly added `toolDisallowlist`, meaning the tool is removed from the runtime visible and executable set.
- **provider-visible tools**: the `tools[]` finally sent to the model request.
- **registry tools**: the set of tools registered and executable inside the runtime.
- **parent denylist**: the `toolDisallowlist` obtained from the top-level CLI flag.
- **subagent profile denylist**: the existing `disallowedTools` of a subagent profile/frontmatter, expressing only which tools the sub-agent itself subtracts further.

## User-visible semantics

### CLI help contract

- The Chinese and English help uniformly use `-p, --prompt <text>`, with the prompt passed in as one string argument.
- `--print`, `--settings`, `--permission-mode`, `--max-turns`, `--allowed-tools` and `--allow-main-worktree-yolo`, which the parser does not implement, are not shown; they continue to be reported as unknown arguments, and no compatibility parsing is added.
- The denylist lists the two aliases in only one entry, stating that it applies only to this prompt/TUI, does not modify persisted configuration, and is not a permission rule matched by command content.
- This cleanup only fixes wording and documents, and does not change argument parsing, tool registration, permissions, protocol or session lifecycle.

### Flag semantics baseline

- The CLI help exposes `--disallowedTools, --disallowed-tools <tools...>`, described as tool names to deny separated by commas or spaces.
- The SDK/subprocess forwarding path serializes the `disallowedTools` array as `--disallowedTools` plus a comma-joined value.
- The command/skill frontmatter has both `disallowed-tools` and the normalized alias `disallowedTools`; the semantics are removing it from the model tool surface while the current file is active.
- The meaning of `disallowedTools` in the agent schema is removing from the default tool set; if `tools` is set explicitly, `disallowedTools` is ignored.
- At this stage Spark uses `-p` as the short alias of `--prompt`, expressing the headless prompt entry.

### Supported flags

```bash
spark --disallowedTools Bash,Edit -p "analyze this"
spark --disallowed-tools Bash,Edit -p "analyze this"
spark --disallowedTools Bash --disallowedTools Edit -p "analyze this"
spark -p "analyze this" --disallowedTools Bash Edit
spark -p "analyze this" --disallowed-tools "Bash Edit"
```

### variadic boundary

```bash
# This is parsed as disallowedTools = ["Bash", "Edit"], prompt = "analyze this",
# because <tools...> swallows the following bare positionals until the next option; -p is an option boundary.
spark --disallowedTools Bash Edit -p "analyze this"

# If there is no option boundary after it, the bare positional keeps being treated as disallowedTools.
spark --disallowedTools Bash Edit SomeBareToken

# This is parsed as disallowedTools = ["Bash(git *)", "Edit"],
# because inside a quoted token the split is still by plain spaces outside parentheses, and the `git *` inside the parentheses stays in the same rule.
# When registering tools only the name before the parenthesis is taken, so the whole Bash and Edit are removed, with no git command matching.
spark -p "analyze this" --disallowedTools "Bash(git *) Edit"
```

### Name normalization

- The input is split by commas or plain spaces inside each argv token, with commas/spaces inside parentheses not split, and empty items removed.
- Complete tool rule strings are supported, for example `Bash(git *)`, `Read(~/.zshrc)`, `mcp__github__get_issue`.
- Tool name matching takes the tool name prefix of the rule string: the tool name of `Bash(git *)` is `Bash`; with no parentheses the whole string is the tool name.
- `web_search` is normalized to `WebSearch`, aligned with the existing allowlist helper.
- Other tool names stay case-sensitive.
- A rule with arguments such as `Bash(git *)` removes the whole `Bash` tool in this feature, rather than removing only some Bash command sub-rule; this is because the provider-visible `tools[]` can only appear or disappear by tool schema, and cannot hide only a command pattern of Bash.

## Affected files

### Design documents to create or modify

- Modify: `apps/spark-cli/docs/design/v2/tool/18-cli-tool-visibility-denylist.md`
- Optional Modify: `apps/spark-cli/docs/design/v2/tool/README.md`
- Optional Modify: `apps/spark-cli/docs/design/v2/tool/00-tool-change-chain.md`

### CLI entry

- Modify: `apps/spark-cli/packages/cli/src/run.ts`
- Modify: `apps/spark-cli/packages/cli/src/prompt-command.ts`
- Modify: `apps/spark-cli/packages/cli/src/tui-command.ts`
- Modify: `apps/spark-cli/packages/cli/src/tui-prompt-handler.ts`
- Modify: `apps/spark-cli/packages/i18n/src/locales/en-US.ts`
- Modify: `apps/spark-cli/packages/i18n/src/locales/zh-CN.ts`

### Runtime config and tool registration

- Modify: `apps/spark-cli/packages/core/src/runtime/types.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/tool-allowlist.ts`
- Create: `apps/spark-cli/packages/core/src/tool/tool-visibility.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/agent-runtime.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/embedded-search-branch.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/mcp.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/subagent.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/handlers/index.ts`
- Modify: `apps/spark-cli/packages/core/src/mcp/index.ts`

### Tests

- Modify: `apps/spark-cli/packages/cli/tests/cli.unit.test.ts`
- Modify: `apps/spark-cli/packages/core/tests/main-tool-pool.test.ts`
- Modify: `apps/spark-cli/packages/core/tests/mcp-tool-bridge.test.ts`
- Modify: `apps/spark-cli/packages/core/tests/subagent-explore.test.ts`

When implementing, prefer appending to existing test files, and do not split out a new test file for a single small assertion.

---

## Phase 0: Confirm before implementation

**Goal:** Confirm that the current working tree, test commands and target files still match this document.

**Checklist**

- [ ] Run `git status --short --branch`, and confirm there are no user changes that are not understood.
- [ ] Run `rg "toolAllowlist|disallowedTools|allowedTools" apps/spark-cli/packages -n`, and confirm the related entries have not been migrated heavily again.
- [ ] Run `rg "parseGlobalArgs|runPrompt|createTuiSubmitPrompt" apps/spark-cli/packages/cli -n`, and confirm the CLI entry locations.
- [ ] Run `rg "RegisterBuiltInToolsOptions|RegisterMcpToolsOptions|resolveSubagentToolAllowlist" apps/spark-cli/packages/core -n`, and confirm the tool registration and subagent derivation locations.
- [ ] If file locations are found to have changed, first update "Affected files" in this document and then continue.

**Acceptance**

- [ ] The entry files listed in this document match the current code.
- [ ] No code implementation change happens in Phase 0.

---

## Phase 1: CLI parsing and runtime config pass-through

**Goal:** The CLI can accept `--disallowedTools` / `--disallowed-tools`, and pass the normalized tool-name array into the runtime config.

**Files**

- Modify: `apps/spark-cli/packages/cli/src/run.ts`
- Modify: `apps/spark-cli/packages/cli/src/prompt-command.ts`
- Modify: `apps/spark-cli/packages/cli/src/tui-command.ts`
- Modify: `apps/spark-cli/packages/cli/src/tui-prompt-handler.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/types.ts`
- Modify: `apps/spark-cli/packages/cli/tests/cli.unit.test.ts`

**Interfaces**

- Produces:
  - `AgentRuntimeConfig.toolDisallowlist?: readonly string[]`
  - CLI normalized denylist: `readonly string[] | undefined`
- Consumes later:
  - Phase 2 registry filters consume `toolDisallowlist`
  - Phase 4 subagent inheritance consumes `toolDisallowlist`

**Checklist**

- [ ] Add `toolDisallowlist?: readonly string[]` to `AgentRuntimeConfig`.
- [ ] Add `short: "p"` to the `prompt` option of `parseGlobalArgs`, so that the headless prompt entry in the document examples is runnable.
- [ ] Add an `extractDisallowedToolsArgs` preprocessing step before `parseGlobalArgs`:
  - [ ] Support `--disallowedTools`
  - [ ] Support `--disallowed-tools`
  - [ ] Support `--disallowedTools=value`
  - [ ] Support the same flag appearing repeatedly
  - [ ] Consume the following argv tokens until the next option token
- [ ] Do not hand `--disallowedTools` directly to `node:util.parseArgs`; the current Node `parseArgs` cannot express the required `<tools...>` variadic behavior.
- [ ] Add a CLI-layer normalization helper, with behavior:
  - [ ] Accept the `readonly string[]` collected by preprocessing
  - [ ] Split by commas or plain spaces outside parentheses; commas/spaces inside parentheses stay in the current rule
  - [ ] Remove empty items
  - [ ] Convert `web_search` to `WebSearch`
  - [ ] Deduplicate and keep first-occurrence order
  - [ ] Return `undefined` for an empty array
- [ ] Add `toolDisallowlist?: readonly string[]` to the `runPrompt` signature.
- [ ] Add `toolDisallowlist` to the `runtimeConfig` of headless `createSparkApp`.
- [ ] Add `toolDisallowlist?: readonly string[]` to the `runTuiCommand` signature.
- [ ] Add `toolDisallowlist?: readonly string[]` to the `createTuiSubmitPrompt` signature.
- [ ] Add `toolDisallowlist` to the `runtimeConfig` of TUI `createSparkApp`.
- [ ] Do not write `toolDisallowlist` into `resolveAppConfigOptions` or any persisted config override.

**Test checklist**

- [ ] CLI unit test covers `--disallowedTools Bash,Edit`.
- [ ] CLI unit test covers `--disallowed-tools Bash,Edit`.
- [ ] CLI unit test covers repeated arguments `--disallowedTools Bash --disallowedTools Edit`.
- [ ] CLI unit test covers the variadic option-boundary behavior of `--disallowedTools Bash Edit --prompt "hello"`.
- [ ] CLI unit test covers `-p "hello" --disallowedTools Bash`.
- [ ] CLI unit test covers `--disallowedTools "Bash(git *) Edit"`.
- [ ] CLI unit test covers that `--disallowedTools web_search` becomes `WebSearch` after being passed into the runtime.
- [ ] CLI unit test covers that an empty value does not produce an empty array.
- [ ] CLI unit test keeps the unknown option strict reject behavior.
- [ ] TUI prompt handler unit test covers runtimeConfig carrying `toolDisallowlist`.

**Suggested test commands**

```bash
pnpm --filter @spark/cli exec node --disable-warning=DEP0205 --import tsx --test tests/cli.unit.test.ts
```

If the filter name does not match, run first:

```bash
pnpm -r list --depth -1 | rg "@spark/cli|forge-cli"
```

**Acceptance**

- [ ] `forge --disallowedTools Bash,Edit -p "..."` no longer fails because of an unknown option.
- [ ] `forge -p "..." --disallowedTools Bash` is runnable.
- [ ] Both headless and TUI can pass the denylist into `AgentRuntimeConfig`.
- [ ] It is not yet required that a denied tool is actually removed; that is the acceptance of Phase 2.

---

## Phase 2: Remove tools at the built-in and MCP registration layer

**Goal:** A built-in/MCP tool hit by `toolDisallowlist` does not enter the runtime registry.

**Files**

- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/tool-allowlist.ts`
- Create: `apps/spark-cli/packages/core/src/tool/tool-visibility.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/agent-runtime.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/handlers/index.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/mcp.ts`
- Modify: `apps/spark-cli/packages/core/src/mcp/index.ts`
- Modify: `apps/spark-cli/packages/core/tests/main-tool-pool.test.ts`
- Modify: `apps/spark-cli/packages/core/tests/mcp-tool-bridge.test.ts`

**Interfaces**

- Produces:
  - `normalizeToolNameAlias(toolName: string): string`
  - `getToolRuleName(rule: string): string`
  - `createToolRuleNameSet(rules?: readonly string[]): ReadonlySet<string> | undefined`
  - `isToolNameDisallowed(toolName: string, disallowedTools?: readonly string[]): boolean`
  - `filterDisallowedToolNames(toolNames: readonly string[], disallowedTools?: readonly string[]): readonly string[]`
  - `RegisterBuiltInToolsOptions.disallowedTools?: readonly string[]`
  - `RegisterMcpToolsOptions.disallowedTools?: readonly string[]`
- Consumes:
  - `AgentRuntimeConfig.toolAllowlist`
  - `AgentRuntimeConfig.toolDisallowlist`

**Checklist**

- [ ] Add `tool/tool-visibility.ts`, converging tool rule name extraction, alias normalization and denylist filtering into one helper.
- [ ] Migrate the `web_search -> WebSearch` normalization to the shared helper, keeping the existing `resolveBuiltInToolAllowlist` behavior compatible.
- [ ] Add `disallowedTools` to the `registerBuiltInTools` options.
- [ ] The judgment order of the built-in registration loop is:
  - [ ] If `allowedTools` exists and the current tool is not in it, skip
  - [ ] If the current tool is in `disallowedTools`, skip
  - [ ] Otherwise register
- [ ] When `AgentRuntime` is constructed, pass `this.config.toolDisallowlist` to `registerBuiltInTools`.
- [ ] Add `disallowedTools` to `RegisterMcpToolsOptions`.
- [ ] The MCP registration loop does deny filtering by exact tool name.
- [ ] `runtime/methods/mcp.ts` passes `this.config.toolDisallowlist` to MCP registration.
- [ ] Do not do the main filtering at the provider adapter layer; the main filtering responsibility sits at the registry registration layer.
- [ ] Optionally add a defensive filter: `filterRuntimeVisibleTools` can filter denied tools again, but cannot be the only line of defense.

**Test checklist**

- [ ] core unit test covers that after `toolDisallowlist: ["Bash"]` the registry has no `Bash`.
- [ ] core unit test covers that after `toolDisallowlist: ["Bash(git *)"]` the registry has no `Bash`.
- [ ] core unit test covers that the provider-visible `tools[]` has no `Bash`.
- [ ] core unit test covers that with `toolAllowlist: ["Read", "Bash"]` and `toolDisallowlist: ["Bash"]` only `Read` remains.
- [ ] core unit test covers that after `toolDisallowlist: ["web_search"]` the provider-visible set does not contain `WebSearch`.
- [ ] MCP unit test covers that an exact MCP tool name is not registered after being denied.
- [ ] MCP unit test covers that `mcp__server__tool(*)` removes the MCP tool of the same name by tool name prefix.
- [ ] MCP unit test covers that deny does not affect other tools of the same server.

**Suggested test commands**

```bash
pnpm --filter @spark/core exec vitest run tests/main-tool-pool.test.ts tests/mcp-tool-bridge.test.ts
```

**Acceptance**

- [ ] A denied built-in tool does not appear in the registry.
- [ ] A denied built-in tool does not appear in the provider-visible `tools[]`.
- [ ] A denied MCP tool does not appear in the registry.
- [ ] The deny wins rule is proven by tests.

---

## Phase 3: Align embedded search branch semantics

**Goal:** When `Bash` is denied, the embedded search branch no longer wrongly judges Bash as available.

**Files**

- Modify: `apps/spark-cli/packages/core/src/runtime/methods/embedded-search-branch.ts`
- Modify: `apps/spark-cli/packages/core/tests/main-tool-pool.test.ts`

**Interfaces**

- Consumes:
  - `AgentRuntimeConfig.toolAllowlist`
  - `AgentRuntimeConfig.toolDisallowlist`
  - The visibility helper of Phase 2
- Produces:
  - `resolveRuntimeEmbeddedSearchEnabled` correctly considers the denylist

**Checklist**

- [ ] Update the `bashAvailable` judgment of `resolveRuntimeEmbeddedSearchEnabled`.
- [ ] The judgment semantics are:
  - [ ] the allowlist does not exist or contains `Bash`
  - [ ] and the denylist does not contain `Bash`
- [ ] Keep the existing `toolset === "explore"` behavior.
- [ ] `refreshBranchAwareBuiltInTools` keeps passing the allowlist and denylist when registering the direct search fallback tools.
- [ ] Record explicitly: if the user denies only `Bash`, whether the direct fallback makes `Glob/Grep` appear after embedded search is closed must be fixed by tests as the current product semantics.

**Recommended product semantics**

The suggested semantics of the first version are:

- `--disallowedTools Bash` means Bash is unavailable.
- Because embedded search depends on Bash, embedded search is no longer enabled.
- If the direct fallback branch registers `Glob/Grep`, they remain available, unless the user also passes `--disallowedTools Glob,Grep`.
- If the product expects "denying Bash must also forbid all search fallbacks", `Glob/Grep` must also be written into the spec as derived denies, and then implemented.

**Test checklist**

- [ ] Cover that `resolveRuntimeEmbeddedSearchEnabled` is false when `toolDisallowlist: ["Bash"]`.
- [ ] Cover that deny wins when `toolAllowlist: ["Bash"]` and `toolDisallowlist: ["Bash"]`.
- [ ] Cover the provider-visible result of `Glob/Grep` under the direct fallback, with the test fixed by the semantics recommended in this document.

**Suggested test commands**

```bash
pnpm --filter @spark/core exec vitest run tests/main-tool-pool.test.ts
```

**Acceptance**

- [ ] When `Bash` is denied, the runtime does not consider Bash-backed embedded search available.
- [ ] The search branch behavior is fixed by tests, and does not depend on manual guessing.

---

## Phase 4: Subagent inherits the parent denylist

**Goal:** The parent CLI denylist still takes effect on the subagent child runtime, to avoid being bypassed by a profile's explicit tools.

**Files**

- Modify: `apps/spark-cli/packages/core/src/runtime/methods/subagent.ts`
- Modify: `apps/spark-cli/packages/core/tests/subagent-explore.test.ts`

**Interfaces**

- Consumes:
  - `this.config.toolDisallowlist`
  - `request.allowedTools`
  - `request.disallowedTools`
  - subagent profile `disallowedTools`
- Produces:
  - `toolDisallowlist` in the child runtime config
  - The child runtime `toolAllowlist` has already subtracted the parent denylist and the profile/request denylist

**Checklist**

- [ ] Pass `toolDisallowlist: this.config.toolDisallowlist` when creating the child runtime config.
- [ ] `resolveSubagentToolAllowlist` merges the deny sources:
  - [ ] parent `this.config.toolDisallowlist`
  - [ ] the `disallowedTools` of the request/profile layer
- [ ] When `allowedTools: ["*"]` is expanded, subtract the merged denylist from the parent-visible tools obtained from `this.getTools()`.
- [ ] With an explicit `allowedTools: ["Bash"]`, if the parent denylist contains `Bash`, the result must not contain `Bash`.
- [ ] Keep the existing subagent dispatch tool self-filtering logic, for example not wrongly exposing the Task/Agent dispatch tools to the child.
- [ ] Keep the Skill special case: add it only when skills exist and `Skill` is not hit by any denylist.
- [ ] The subagent MCP required-server check uses the effective allowed tools with the parent/profile denylist already subtracted, so that an MCP tool denied by the parent does not still trigger a missing-server error.

**Test checklist**

- [ ] Cover that with parent `toolDisallowlist: ["Bash"]` and subagent `allowedTools: ["*"]` the child does not contain `Bash`.
- [ ] Cover that with parent `toolDisallowlist: ["Bash"]` and subagent explicit `allowedTools: ["Bash", "Read"]` the child contains only `Read`.
- [ ] Cover that the profile/request `disallowedTools` and the parent denylist take effect merged.
- [ ] Cover that when `Skill` is denied by the parent it is not automatically added back because skills exist.
- [ ] Cover that when the parent denies an MCP tool in the profile, that MCP server is no longer required to be connected.

**Suggested test commands**

```bash
pnpm --filter @spark/core exec vitest run tests/subagent-explore.test.ts
```

**Acceptance**

- [ ] The top-level `--disallowedTools Bash` takes effect on both the main agent and the child agent.
- [ ] A subagent profile cannot add back a tool the parent has already denied.

---

## Phase 5: CLI help, documents and user notes

**Goal:** Users can understand the exact semantics of this flag from help and documents, avoiding confusion with the permission denylist.

**Files**

- Modify: `apps/spark-cli/packages/i18n/src/locales/en-US.ts`
- Modify: `apps/spark-cli/packages/i18n/src/locales/zh-CN.ts`
- Modify: `apps/spark-cli/docs/design/v2/tool/18-cli-tool-visibility-denylist.md`
- Optional Modify: `apps/spark-cli/docs/design/v2/tool/README.md`

**Checklist**

- [ ] The Chinese and English help each use one entry to list `--disallowed-tools, --disallowedTools <tools...>`.
- [ ] The Chinese and English help use tool-name examples such as `"Bash Edit"`, stating that comma or space separation is supported.
- [ ] The Chinese and English help/spec state clearly that this removes the whole tool from the available tool set of this prompt/TUI, and is not a permission rule matched by command content.
- [ ] The document examples include comma-separated and repeated flags.
- [ ] The document states clearly that a `Bash(...)` rule removes the whole `Bash` tool, with no Bash subcommand-level provider-visible trimming.
- [ ] The document states clearly that this is runtime scoped and not persisted.
- [ ] If the README has a tool spec index, add the link to `18-cli-tool-visibility-denylist.md`.

**Test checklist**

- [ ] A CLI help snapshot or text unit test covers the new flag.
- [ ] Manually run `forge --help`, and confirm the wording does not wrap badly in Chinese/English environments.

**Suggested test commands**

```bash
pnpm --filter @spark/cli exec node --disable-warning=DEP0205 --import tsx --test tests/cli.unit.test.ts
```

**Acceptance**

- [ ] Users can see from help that this flag is a tool visibility control.
- [ ] The document does not describe this feature as a permission rule.

---

## Phase 6: End-to-end verification and regression

**Goal:** Prove that the final provider request contains no denied tools, and that the runtime cannot execute denied tools.

**Checklist**

- [ ] Run the CLI unit tests.
- [ ] Run the core tool pool unit tests.
- [ ] Run the WebSearch unit tests.
- [ ] Run the MCP registration related unit tests.
- [ ] Run the subagent related unit tests.
- [ ] Run `pnpm typecheck`.
- [ ] Run `pnpm lint`.
- [ ] Use debug/model-io or a test double to confirm that after `--disallowedTools Bash` the provider request `tools[]` does not contain `Bash`.
- [ ] Use debug/model-io or a test double to confirm that after `--disallowedTools web_search` the provider request does not contain `WebSearch`.
- [ ] Use a subagent test to confirm that the child runtime does not contain a tool denied by the parent.

**Suggested verification commands**

```bash
pnpm --filter @spark/cli exec node --disable-warning=DEP0205 --import tsx --test tests/cli.unit.test.ts
pnpm --filter @spark/core exec vitest run tests/main-tool-pool.test.ts tests/mcp-tool-bridge.test.ts tests/subagent-explore.test.ts
pnpm typecheck
pnpm lint
```

If the package filter name does not match the current workspace, first confirm with the commands below:

```bash
pnpm -r list --depth -1 | rg "forge-cli|core"
```

**Acceptance**

- [ ] All unit tests pass.
- [ ] `pnpm typecheck` passes.
- [ ] `pnpm lint` passes.
- [ ] There are no denied tools in the provider-visible request.
- [ ] There are no denied tools in the runtime registry.

---

## Phase 7: Code review focus

**Checklist**

- [ ] `permission.disallowedTools` is not used as the source of this feature.
- [ ] `toolDisallowlist` is not written into persisted config.
- [ ] Deny wins covers built-in, MCP and subagent.
- [ ] The `web_search` alias is compatible with the existing `toolAllowlist`.
- [ ] The Bash availability judgment of embedded search includes the denylist.
- [ ] A subagent's explicit tools cannot bypass the parent denylist.
- [ ] The provider adapter does not carry the main filtering responsibility.
- [ ] The CLI strict parser still rejects unknown arguments.
- [ ] The docs/help do not promise a wildcard or a permission matcher.
- [ ] No desktop/app-server/mobile remote protocol change is introduced.

---

## Suggested phased commits

If the implementation needs to be split into commits, the suggested order is:

```bash
git commit -m "docs: specify cli tool visibility denylist"
git commit -m "feat(cli): parse disallowed tools flag"
git commit -m "feat(runtime): filter disallowed tools from registries"
git commit -m "feat(runtime): inherit tool denylist in subagents"
git commit -m "test(cli): cover disallowed tools flag"
```

Before the actual commit, go by the final diff; do not create meaningless commits just to match the split above.

## Rollback Plan

- If the CLI parser has compatibility problems, first roll back the flag exposure of Phase 1, and keep the pending state in the document.
- If registry filtering causes an embedded search or MCP regression, first roll back the runtime usage points of Phase 2/3, and keep the helper and the failing test samples for further diagnosis.
- If subagent inheritance causes a dispute over existing profile behavior, keep the parent registry deny, and do not allow the main agent to expose a denied tool; the subagent inheritance semantics go back to this document for re-review before landing.

## Open Questions

- Is wildcard support needed, for example `mcp__github__*`? Currently only rule strings like `Bash(git *)` are defined; to extend wildcards to the tool name itself, the matcher priority, escaping rules and differences from the permission matcher need to be defined.
- Should `--disallowedTools Bash` also disable the `Glob/Grep` direct search fallback? This document by default does not, and the user can explicitly deny `Glob,Grep`.
- Is exposing a same-named config needed for desktop/app-server/mobile remote? Not in the first version of this document.

## Done Definition

- [ ] `forge --disallowedTools Bash,Edit -p "..."` is runnable.
- [ ] `forge -p "..." --disallowedTools Bash` is runnable.
- [ ] `forge --disallowed-tools Bash,Edit -p "..."` is runnable.
- [ ] A denied built-in tool is not in the registry.
- [ ] A denied MCP tool is not in the registry.
- [ ] A denied tool is not in the provider-visible `tools[]`.
- [ ] The subagent child runtime cannot regain a tool denied by the parent.
- [ ] The semantics of `permission.disallowedTools` is unchanged.
- [ ] The Chinese/English help is updated.
- [ ] This document is updated according to the final semantics.
- [ ] The target unit tests, `pnpm typecheck` and `pnpm lint` all pass.
