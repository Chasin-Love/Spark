# Built-In Subagent Colors

Built-in subagents must provide explicit colors on their profile data, not relying on the UI's name-hash fallback.

- `general-purpose` uses `blue`.
- `Explore` uses `cyan`.
- The UI keeps the name-hash fallback only for old events, external agents or custom subagents without a configured color.
- Built-in colors are identity markers only; they do not express success, failure or danger semantics.

This avoids the built-in `general-purpose` rendering as `red` from a name-hash result, which would make users think it is an error or danger state.
