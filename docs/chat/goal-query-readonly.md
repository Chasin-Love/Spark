# Goal Query Readonly

## Background

Although `/goal` and `/target` show in the chat area in the shape of a user query, they are not ordinary prompts:

- The send entry routes them to session goal control commands.
- set / replace writes the current session target and may trigger goal continuation.
- pause / resume / clear / show are goal state controls and must not be treated as retryable natural-language queries.

## Interaction constraints

User messages in the chat area produced from plain-text `/goal ...` or `/target ...` stay read-only:

- The user message's edit / retry actions are not shown.
- Read-only actions like copy, time display and expanding long text stay available.
- The `/goal` / `/target` at the start of the query body is submission control syntax; the read-only user bubble keeps using the Goal
  icon and command semantic color to show the `goal` / `target` labels, but never renders the leading `/`, and the following goal
  body keeps the plain user text style.
- Copy, inline edit and command intent still use the original `UserInputRow.text`; the display layer
  omitting the `/` must not make them lose the original `/goal` / `/target`.
- A `/goal` mentioned inside ordinary body text is unaffected.
- A `/goal ...` with attachments is not handled as a goal slash command and keeps plain message behavior.
- A `/goal ...` with context attachments like web elements or session selections is likewise shown as a plain message; it must not be mis-rendered as a goal query
  just because its context block was stripped from the visible body.

Omitting `/` from the command token only changes the renderer's read-only body; it changes neither the message text, the copied content, the edit target, nor
the projection semantics of desktop continuous / web remote replayable; desktop and mobile Web share the same
row rendering component, using the existing semantic colors to stay compatible with light and dark themes.

## Implementation constraints

The UI decision must reuse the same visible slash command semantics as the send entry, never judging by a bare string containing
`/goal`. This avoids misjudging ordinary discussion text, internationalized copy, or messages with file or context attachments as
goal queries. Display parsing only identifies an already-confirmed goal query and omits
the leading `/` in the command label; the authoritative original text still uses `UserInputRow.text`, and command must never be reverse-inferred or rewritten from the render result
intent。
