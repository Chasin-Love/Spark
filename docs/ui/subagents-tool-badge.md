# Subagents Tool Badge

The subagent list in Settings shows only a tool-permission summary, not the real tool list.

- When `tools` is missing, an empty array, or contains `"*"`, the subagent inherits or allows all tools, and the list badge shows `All tools` / `全部工具`.
- Only when `tools` explicitly lists tool names without `"*"` does the list badge show `{count} tools` / `{count} 个工具`.

This avoids mis-displaying the `"*"` wildcard as `1 个工具` ("1 tool").
