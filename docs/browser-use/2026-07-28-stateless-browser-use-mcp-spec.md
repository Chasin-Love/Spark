# 2026-07-28 Browser Use MCP Approach Archive

> Status: abandoned approach (2026-08-06). This document keeps only the design decision trail and is not a basis for current implementation.

## Rejected Approach

The original 728 rework added a standalone `browser_use` MCP server, exposing to the model:

- `browser_context_create`
- `browser_js`
- `browser_context_close`
- opaque `context_handle`

That approach gave every `browser_js` call a fresh kernel, but it also changed Browser Use's model tool identity, prompt, permission card, result display and lifecycle semantics, exceeding the product boundary of "make the existing node_repl execution kernel stateless".

## Current Decision

The current implementation takes [mcp-stateless-node-repl.md](../mcp-stateless-node-repl.md) as the sole source of truth:

- Browser Use keeps using `mcp__node_repl__js`;
- `js_reset` and `js_add_node_module_dir` are kept;
- No dedicated `browser_use` tool or handle is exposed;
- The `node_repl` MCP frontend is shared per workspace and uses MCP `2026-07-28`;
- Each `js` call uses a one-shot Worker, with no global or Node module cache across calls;
- Page, tab and browser backend continuity stay managed by the existing `BrowserControlPort` / session registry;
- Session routing only accepts the host-injected namespaced request context, verified by both the private broker token and the authoritative `requireSession`.

```text
workspace-scoped node_repl frontend
  ├─ js(session A) -> one-shot Worker -> BrowserControlPort(session A)
  └─ js(session B) -> one-shot Worker -> BrowserControlPort(session B)

Worker state: per call only
Browser/tab state: existing session authority
```

The old create/js/close and handle lifecycle E2E are deleted and must not be templates for later implementations.
