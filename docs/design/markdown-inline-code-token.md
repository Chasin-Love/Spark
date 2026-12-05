# Markdown Inline Code Token

Markdown inline code uses its own background token `--color-markdown-inline-code`.

## Design constraints

- `--color-markdown-inline-code` maps to `--color-tag`, expressing a lightweight capsule label, not promoted to the card level.
- Inline code text keeps inheriting the Markdown body's `--color-foreground` for reading continuity.
- Code blocks do not use this token; they stay controlled by the CodeBlock / CodeViewer code themes.
- `font-mono` uses a cross-platform CJK-safe font stack: Latin characters prefer the system monospace font; Simplified Chinese falls back to `Microsoft YaHei UI` / `Microsoft YaHei` on Windows, `PingFang SC` on macOS, and `Noto Sans CJK SC` on Linux; Chinese must never land on the SimSun that generic `monospace` picks.
- CodeViewer / DiffViewer must reuse the same font stack through `--diffs-font-family: var(--font-mono)` and must not keep `@pierre/diffs`' built-in fallback that lacks a CJK sans-serif.

## Implementation locations

- The token is defined in `packages/ui/src/styles.css`.
- Markdown inline code rendering lives in `packages/ui/src/components/ai-elements/message.tsx`.
- Font mapping for Markdown code blocks, file preview and full diffs lives in `packages/ui/src/components/ui/code-viewer.tsx` and `packages/ui/src/components/ui/diff-viewer.tsx`.
