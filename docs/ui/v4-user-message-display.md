# V4 User Message Display

The V4 conversation `userInput` row keeps the authoritative `text` and attachments as its data source, and the read-only bubble restores the old `UserMessage` display semantics. Display state is renderer-local UI; it is not written to the conversation snapshot and does not change the desktop continuous or mobile replayable chains.

## Body and Structured References

- Mention markdown restores in the read-only body as skill, session, file/directory, subagent and command tags; internal paths or session targets are not shown directly.
- A goal control query confirmed at the send entry renders a leading `/goal` / `/target` in the read-only body as a
  Goal-icon `goal` / `target` tag without the `/`; same-named text that degraded to a plain prompt stays as-is.
- Copy and edit (composer edit mode) always use the original `userInput.text`, never the flattened display text.
- Attachments, Web element context and the conversation selection chip sit outside the body collapse area, fully visible even with the body collapsed.

## Long Body Collapse

- The user body's default max visible height is `120px`; without overflow, no mask or control button shows.
- With `scrollHeight > 121px` it becomes expandable. Collapsed state uses a bottom fading mask, with the expand button centered at the bubble's bottom.
- On expand, the body height transitions to the measured full `scrollHeight` and the button switches to collapse; clicking again restores `120px`.
- The height transition is `300ms` and respects `prefers-reduced-motion`.
- When the body text changes, reset to collapsed and re-measure, so the virtual timeline reusing a row does not carry over the previous message's expanded state.
- Use `ResizeObserver` to cover window width, font and mention/file icon layout changes; measurements batch through `requestAnimationFrame`, and the observer and RAF must be cleaned up on unmount.
- Desktop and mobile Web remote control share the same collapse semantics. The button is normally tappable on touch, not relying on hover.
