# Model Provider Context Window Badge

The model list on the model provider settings page shows the context window capacity inline on the right of the model ID input.

## Display rules

- Use the compact token capacity format: English like `128K`, `200K`, `1M`, `1.5M`; Chinese like `12.8万`, `20万`, `100万`, `150万`.
- The token capacity format follows locale; English uses `K` / `M` / `B`, Chinese uses `万` / `亿`.
- `[1m]` suffix models keep the runtime rule forcing a 1,000,000 context window; the display unit still follows locale.
- The full meaning is exposed through the accessible label as `上下文窗口：{value}` / `Context window: {value}`.

## Layout rules

- The capacity pill stays inside the model ID input, avoiding a new list column width.
- Fixed space is reserved on the input's right side; long model IDs still shrink within the input itself.
- Use semantic tokens: `bg-surface`, `border-border`, `text-foreground-subtle`, compatible with light and dark themes.
