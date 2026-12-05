# CodeViewer @pierre/diffs Rendering

`packages/ui/src/components/ui/code-viewer.tsx` is now reimplemented around the `@pierre/diffs` code file model:

- Preview files are expressed with `FileContents`: `name`, `contents`, `lang`, `cacheKey`
- Rendered with the `File` component from `@pierre/diffs/react`
- Only code preview parameters are kept: language, highlight toggle, line numbers, wrapping, theme and font size

The old hand-written Shiki/grid implementation is removed; the current CodeViewer has its
code lines, line numbers and annotation rendering hosted directly by the `File` component from `@pierre/diffs/react`.

Markdown code blocks use CodeViewer for read-only code display; comments are not supported.
