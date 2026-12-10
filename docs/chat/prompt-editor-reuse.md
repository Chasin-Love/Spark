# Prompt Editor Reuse Note

> **Current status**: `ChatPromptEditor` is used only by the V4 main composer. User message editing no longer uses an inline editor; it reuses the bottom main composer's edit mode instead. See [Composer edit mode](../ui/composer-edit-mode.md).

`ChatPromptEditor` is the chat input's lightweight shared editor, hosting `LexicalChatInput`, submit/cancel buttons, optional quick entries and workspace file drop.

The main `packages/ui/src/v4/ConversationComposer.tsx` keeps session-level capabilities such as toolbar, prompt enhance, attachment picker and stop generation; `ChatPromptEditor` handles only generic editing. When editing the last message or a queued message, the main composer enters edit mode: the top shows an edit status bar with "取消" ("Cancel"), and "对话 + 文件重置" ("Conversation + file reset") also sits in the status bar; the original message position shows only a "正在下方编辑" ("Editing below") placeholder.

Workspace file tree drag-to-append mention logic is centralized in `workspaceFileComposer`, keeping `@file` mention semantics consistent between edit mode and normal input.
