# Composer toolbar layout

Registers the layout responsibilities of the existing \`useComposerToolbarFit\` and \`fitComposerToolbar\`, keeping the original entry and implementation.

- Only reads toolbar DOM sizes and updates compact display attributes; it holds no model selection, permission, or session state.
- A React hook uniformly manages size and content observers and cleans up on unmount; the measurement copy does not change actual control interaction.
- The normal entry and the merged-model entry follow their own existing shrink orders; desktop and narrow screens share one layout function.
- Collapse tiers go by \`data-composer-collapse-priority\` as \`extension\`, \`0\`, \`1\`, \`2\`, \`3\`: the extension slot \`composer.status\` (\`extension\`) collapses to icon-only first, then Computer, mode, Plan, think text in turn (docs/plugins/extension-host.md §6).
- \`iconOnly\` (single-line input box, Side Pane full-view floating window): the toolbar width varies with content and has no measurable available width; no measuring or cloning, it collapses straight to the last tier in the same order. On close it returns to normal measurement and restores by actual width.
- The original layout and contract unit tests are retired. The public layout entry and each tier need browser or desktop acceptance coverage; old unit tests cannot serve as current evidence.
