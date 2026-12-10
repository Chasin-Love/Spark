# Subagent Computer Use unavailable boundary

## Goals

Sub-agents must not use the official `forge-cua` Computer Use. The restriction binds only to the official CUA server already verified
by Host authority, never guessing by tool name or display name, so third-party MCPs are unaffected.

The main Agent keeps using canonical `mcp__computer-use__*` and compatible aliases; desktop
`desktop-continuous`, Web remote control `web-remote-replayable`, Host, UI and protocol schema are all unchanged.

## Two-layer boundary

```text
child spawn
  ├─ authority = computeOfficialCuaServerNames(parent config, trusted names)
  ├─ wildcard profile -> remove official server/tools from borrowed snapshot
  ├─ explicit CUA server/tool/selector/skill -> pre-start config error
  └─ child SkillPort -> hide official computer-use

child MCP call (runtime_scope=subagent)
  └─ forge-cua preflight -> return error, never entering kill-switch/Broker/handler
```

The error code is `SUBAGENT_COMPUTER_USE_UNAVAILABLE`, with error text
`Computer Use is not available in subagent`. The producer only trusts the namespaced
`com.forge/request-context.runtime_scope`; missing, malformed or `main` stays compatible, and a same-named top-level field is untrusted.

## Sub-agent semantics

- With no explicit CUA config, wildcard, Explore, general-purpose, custom, background and resume
  sub-agents never see the official CUA server, descriptor, canonical/raw/alias tools or Skill.
- When an official server, canonical/raw/alias tool, MCP server selector or official Skill is explicitly declared, the child
  runtime fails before the first model request, never silently deleting user config.
- Filtering uses the frozen official plugin catalog, plugin id, root path and qualified name; a third-party
  Skill with the same name is unaffected.
- The parent snapshot, parent MCP lifecycle and main Agent registry are not modified.

## Producer semantics

`forge-cua`'s 30 tools share one preflight. With `runtime_scope=subagent` it returns before the kill-switch
check, Broker access and handler, answering `isError`; tools like request access, stop, wait and clipboard
cannot bypass the boundary either. Tool names, schema, annotations, permission groups and the result protocol are unchanged.

## Acceptance

- The sub-agent provider-visible tool/Skill surface contains no official CUA; unofficial MCP/Skill stay usable.
- A CUA call directly bypassing the surface does not trigger the Broker.
- Main Agent official CUA call behavior is unchanged.
- Covers z-code unit tests, forge-cua producer unit tests and one conversation manual-review/replay case.
