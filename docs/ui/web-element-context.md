# Web Element Context

Spark's built-in browser supports adding web page elements to the chat context on desktop.

## Flow

1. The element pick button in the Browser toolbar enters picking mode.
2. `EmbeddedBrowserPane` temporarily injects the picker via Electron `webview.executeJavaScript`.
3. On hover the page shows a highlight and basic-info overlay inside; on click it captures the current element and exits; Esc cancels the picking state.
4. The Renderer dispatches the `forge:web-element-context-add-to-chat` event.
5. The chat composer shows the web element chip, assembling the context into a Markdown text block on send.

## V4 Composer Wiring

V4 adds no protocol field; web element context stays prompt text context, and the chip is only the composer
and transcript's visual shell.

```
EmbeddedBrowserPane
  -> spark:web-element-context-add-to-chat
  -> ConversationComposer/useWebElementContexts
       workspaceKey = workspaceIdentity?.trim() || workspacePath
       transient in-memory contexts[]
  -> WebElementContextAttachmentChip
  -> submit:
       visible text + buildPromptWithWebElementContexts(...)
       contextAttachmentCount > 0
  -> SessionPane:
       parseV4VisibleSlashCommand(..., { contextAttachmentCount })
       contextAttachmentCount > 0 => do not consume /goal or /compact locally
  -> createSession/sendText
  -> ConversationRowView:
       parsePromptWebElementContexts(row.text)
       visible content + read-only WebElementContextAttachmentChip
```

## V4 State Boundaries

- The composer chip lives only in the current React composer memory; switching session, switching workspace or refreshing the page clears it.
- Draft persistence saves only text/editorState, not web element context.
- Context clears after a successful send; a failed send keeps the chip and input for retry.
- `contextAttachmentCount` is only for app-side slash-command protection and does not enter the v4 protocol payload.
- Transcript copy/edit/retry uses the original `row.text`, so the Markdown context block is never lost.

## Boundaries

- The capture logic runs only inside the desktop `webview`, never through the host process or a service.
- Web / mobile do not read cross-site DOM directly; the first version does not support this capability there.
- Context belongs to the current workspace by `workspaceIdentity?.trim() || workspacePath`.
- V4 remote workspaces must keep passing `workspaceIdentity`; filtering context by `workspacePath` alone is forbidden.
- It does not read cookies, localStorage or sessionStorage, nor capture inputs' current value; password inputs are masked.
- Content sent to the Spark Agent is plain-text Markdown, compatible with current providers.

## Captured Fields

- page URL and title
- tag name, role, accessible name
- selector and XPath
- visible text and nearby text
- safe attribute whitelist
- visible bounding rect
- computed style summary: color, background color, font family, font size, font weight, display
- sanitized HTML excerpt

All large text fields are truncated before entering the prompt.
