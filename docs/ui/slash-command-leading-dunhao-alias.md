# Slash Command Leading Dunhao Alias

## Background

With a Chinese input method, a user trying to type `/` as the first character in the chat input to summon slash commands may type the Chinese dunhao `、` instead. Directly including `、` in slash command matching would widen the command parsing boundary and could interfere with normal Chinese punctuation input.

## Goals

- Only handle the user-typed first character `、` in the chat input box.
- When `、` would become the very first character of the whole input, replace it immediately with ASCII `/`.
- After replacement, keep reusing the existing `/` slash command panel, filtering, mention insertion and send parsing logic.
- Do not globally replace dunhao in body text, and do not handle pasted or programmatically prefilled content.

## Boundaries

- Only handle real input with `inputType === "insertText"` and `data === "、"` in the browser `beforeinput` event.
- No replacement when the cursor is not at the very start of the editor, e.g. `你好、` stays as-is.
- Pasted `、goal`, restored historical drafts, external prefill and other programmatic content are not replaced.
- Slash command matching and execution still only recognize the standard `/`; this feature only corrects once before input enters the editor.

## Compatibility

- The logic lives in the Lexical input layer of `packages/ui`; desktop, local Web and phone remote control reuse the same input component.
- Does not modify `@spark/protocol` and does not affect agent, session, continuous/replayable message flow or the remote-control task command queue.

## Acceptance

- Typing `、` in an empty input box turns the content into `/` and naturally summons the slash command panel.
- Typing `、` with the cursor at the start of existing content corrects the first character to `/`.
- Typing `、` with the cursor not at the start of the full text is not replaced.
- Pasting or programmatically writing `、goal` is not replaced.
- The existing `/` slash command behavior is unchanged.
