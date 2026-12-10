# Error Banner Dismissal (current facts)

The dismissal state of the Conversation error banner is pane-local UI state; it is not part of the CLI projection and is not written to the workspace Zustand bucket.

- A fingerprint is composed from session, error code, time and message.
- The current pane keeps only about the 20 most recent dismissed fingerprints, so the same error does not reappear repeatedly in this view.
- After switching or rebuilding a pane, an authoritative error that still exists may be shown again; dismissing the banner does not clear the CLI error state.
- A newly arriving error fingerprint is shown normally.

Implementation entry: `packages/ui/src/v4/SessionPane.tsx`.
