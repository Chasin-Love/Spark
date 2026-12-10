# Mermaid Rendering

## Scope

- Fenced code blocks marked `mermaid` / `mmd` in chat messages, Markdown previews and tool outputs render as Mermaid diagrams; a plain-text code block with no language whose first line is clearly Mermaid diagram syntax also auto-renders.
- The right-side code viewer also shows the diagram directly when it recognizes a `.mmd` / `.mermaid` file.

## Implementation

- Language detection goes through `packages/ui/src/lib/mermaidLanguage.ts` uniformly, so different entries never hand-roll their own checks.
- The diagram rendering component is `packages/ui/src/components/ai-elements/mermaid-block.tsx`, which uses the `@streamdown/mermaid` Mermaid instance and reads the current theme tokens to generate the Mermaid `themeVariables`.
- Mermaid rendering runs serially through a module-level queue, so multiple diagrams initializing the Mermaid global config at once never overwrite each other's theme.

## Zoom preview

- The Mermaid diagram render entry sits in the code block header action area, left of the copy button, always visible on desktop and mobile; the button is disabled while the diagram has not finished rendering. Clicking the entry or double-clicking the diagram area opens the preview dialog.
- The preview dialog is hosted by the generic chart preview component, using a near-fullscreen Dialog on desktop and filling the available viewport on mobile. The dialog only shows the already-rendered SVG, never re-interpreting Markdown or changing streaming message boundaries.
- After the preview opens, it zooms to fit the dialog's visible area and the SVG's visible shape bounds by default; small diagrams also enlarge within the zoom cap, and the Mermaid outer background canvas does not join the fit. The toolbar offers zoom in, zoom out, a zoom-scale menu (zoom to 50% / 100% / 200%, zoom to fit, reset zoom) and close; shortcuts support `Esc` to close and `+` / `-` to zoom.
- The preview viewport supports mouse-drag panning, wheel panning and pointer-centered zoom. A macOS trackpad pinch appears in the browser as a `ctrlKey` wheel event, which the dialog interprets as a zoom centered on the current pointer; a plain two-finger scroll stays a pan.
- Mobile Web supports one-finger drag panning and two-finger pinch zoom through Pointer Events. All gestures only take over inside the dialog content area, avoiding impact on the chat list, remote-control replayable message recovery and the desktop continuous main path.
- The diagram theme keeps reusing the current Mermaid themeVariables, and the preview container uses design tokens like `--color-popover` / `--color-border` / `--color-foreground`, compatible with light, dark and Zai themes.

## Streaming boundary

While a chat message is still streaming, a `mermaid` code block keeps showing its source first; it switches to diagram rendering after the message completes. This avoids unclosed or half-written Mermaid source repeatedly triggering render errors during streaming updates.

## Mermaid code block SVG styling

The diagram keeps showing as an inline SVG from `packages/ui/src/components/ai-elements/mermaid-block.tsx`; `code-block.tsx` only removes the outer panel and language title on the Mermaid rendering branch.

- Diagrams use SVG text labels; default node and edge labels use the existing surface, border and foreground colors, with thin connection lines. Text reuses the host sans-serif font and body text sizing.
- The diagram area and the outer code block have no separate background, border or rounded panel, blending directly into the message body; the language name and file icon are not shown, and the copy and zoom entries stay on the right. Plain code blocks and streaming source display keep their original title and panel.
- Colors and shapes explicitly specified in the source are kept.
- Diagrams shrink to the code block's available width, keeping proportions and text selectable; Chinese text, multiple lines and narrow screens produce no horizontal overflow outside the code block. Large diagrams can be read with the existing zoom preview.
- The existing copy, zoom preview, streaming boundary, render queue and error fallback are kept.
- No changes to the global theme, theme sync, Gen UI or visualize; no new theme layer, rendering framework, cache or layout engine.

Acceptance uses light and dark themes with flowcharts, sequence diagrams and explicit color/shape samples at desktop and phone widths; check SVG text, edge labels, sizing, source fallback and the existing zoom preview. Commit only after runtime evidence and code review are done.
