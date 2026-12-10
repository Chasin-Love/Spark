# Mention Node Tokens

> **Current status**: the input nodes and the V4 conversation user message echo share these tokens.

`packages/ui/src/styles.css` adds a group of theme tokens dedicated to prompt mention nodes:

- `--color-file-node`
- `--color-file-node-hover`
- `--color-file-node-foreground`
- `--color-skill-node`
- `--color-skill-node-hover`
- `--color-skill-node-foreground`
- `--color-command-node`
- `--color-command-node-hover`
- `--color-command-node-foreground`

Purpose:

- Unify the mention node style in the prompt input box and the echo in `UserPrompt`
- Let Zai Light / Zai Dark adjust node colors separately; the default light / dark tokens stay only as the fallback token base
- Avoid hardcoding `sky/violet/primary` Tailwind atomic colors in components
- A mention node is a structured visual label, not a clickable control; both the input box and the message echo use `cursor-default`
- The command mention node's icon semantics stay stable: `/goal` uses target, `/compact` uses scroll-text, plain/custom slash commands use `square-slash`, and colors still come from the command node tokens

## V4 UserPrompt echo rules

A V4 conversation's `userInput.text` keeps the original mention markdown sent to the Agent, and the display layer restores it into structured labels per the old `UserMessage` semantics, never exposing internal paths or session ids directly in the user bubble:

- `[$skill](.../SKILL.md)` and the old format `$skill`: magic-wand icon + readable skill name, with the `SKILL.md` path hidden.
- `[#title](#sess_xxx)` and a bare `#sess_xxx`: conversation icon + title or session id; the session id in the markdown target is not shown twice.
- `[filename](path)` and directory links: show the Material icon + label by file/directory type, hiding the markdown destination.
- `@subagent`: Bot icon + subagent name.
- `/goal`, `/compact` and other slash commands: use the Goal, ScrollText and SquareSlash icons respectively.
- A leading `/goal` / `/target` already identified by the send entry as a goal control command is restored in the read-only user bubble
  as a `goal` / `target` mention label without the `/`; the command node in the input box keeps
  the original slash command semantics.

`/goal` is still bound by the V4 command intent boundary: only when the send entry identifies it as a goal control command is the
`/` omitted in the command label; when it degrades to a plain prompt by carrying plain attachments or hidden context, the original text must be kept,
never re-guessing semantics from the text prefix alone. Copy and inline edit keep using the original `userInput.text`; the mention label only
affects the read-only display.

Code entry points:

- Theme variable definitions: `packages/ui/src/styles.css`
- Mention style reuse: `packages/ui/src/mentions/mentionChip.ts`
- Command node icons and input nodes: `packages/ui/src/mentions/nodes/PromptMentionNode.ts`
- V4 user message echo: `packages/ui/src/v4/ConversationRowView.tsx`

To adjust node colors later, prefer changing the tokens; do not change atomic classes directly in components.
