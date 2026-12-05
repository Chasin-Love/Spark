# Assistant Code Comment Cards

## Status

- This document is the feature spec for how the Spark Renderer parses, displays and jumps to read-only Code Review from the Assistant output `::code-comment{...}`.
- This feature only derives UI, and adds no Spark Protocol, session snapshot, relay, Host or Agent runtime state.
- The capability is off by default; the workspace bridges of Desktop and phone `/remote` turn it on explicitly, while the ordinary Web Server
  entry keeps it off. When off, the existing raw directive display is kept, so that review comments the Agent already output are not silently swallowed by the Renderer.

## Feature summary

| Field | Conclusion |
| --- | --- |
| Change layer | presentation, validation, commit-effect |
| Input | `::code-comment{...}` in a persisted Assistant text row |
| Output | Body projection text + a turn-local single-line code review card group |
| Click effect | Opens the workspace-scoped `code-review` CodeViewer directly, locates the line, and shows the read-only model comment in the existing comment style; the file is not required to be in a Git change |
| Rollout owner | Renderer Root capability `assistantCodeCommentCardsEnabled`, default `false`; the Desktop and phone `/remote` workspace bridges set it explicitly to `true` |
| Recovery | Rebuilt deterministically from the raw row text, with no independent card state persisted |
| Not involved | File existence checks at card generation time, the Assistant Preview Cards 15→10 quota, Composer code-comment drafts, Git diff and historical diff snapshots |

## Directive contract

```text
::code-comment{title="[P1] 空指针风险" body="user 为空时仍会访问 user.id" file="src/user.ts" start=42 end=45 priority=1}
```

- Required: `title`, `body`, `file`, which must be non-empty after trim.
- Optional: `start`, `end`, `priority`.
- `start` / `end` are 1-based positive integers; with only `start`, `end=start`; when `end < start` the line range is not kept, but the comment card can still be shown and locate the file.
- `priority` accepts only `0`, `1`, `2`, `3`; an illegal value degrades to no priority, without dropping the whole comment.
- Other syntactically correct parameters are ignored for now.
- Supports single/double quotes, quote and backslash escapes, Unicode, spaces, Windows drive letters and UNC paths.
- No card is generated on a directive syntax error, a missing required field, or when the latest Assistant row enters `failed`; for a failed turn none of the turn's directives are deleted from the body, so earlier comments are not silently lost.
- Examples inside fenced code, inline code and HTML code/pre are not treated as real directives.

## Body projection and card ownership

```text
raw assistant text rows
        |
        +--> projection per row --> visible Markdown（完整有效 directive 被删除）
        |
        `--> merge whole turn text --> comments[]
                                      |
                                      `--> latest terminal assistant text row
                                           complete / interrupted
```

- After the rollout is on, a complete valid directive does not enter the body Markdown; when alone on a line the whole line is deleted, and when inline it is replaced by one space.
- An unclosed `::code-comment{` at the streaming tail is hidden from the body for now; cards are formed only in the `complete` / `interrupted` terminal states. A `failed` row and content that is still invalid in the terminal state are restored as ordinary body.
- Hide only when the unclosed content is still a legal parameter prefix; if output missing the `}` is already followed by ordinary body, the parameter format is clearly broken, or the protocol sits in a code example, keep the original text, so abnormal model output does not swallow the following answer.
- Cards attach only to the last terminal Assistant text row of the same turn: during streaming, even if the directive is already closed, only the body projection updates and no card is generated early; on `complete` / `interrupted` all legal cards are rebuilt at once. An unclosed streaming tail, `failed`, and non-turn-tail rows show nothing. When the turn tail is failed, the whole turn's body turns off the directive projection and restores the original text.
- Cards are ordered by the directive's order in the body, not following the reverse order rule of Assistant Preview Cards.
- Collapsed by default; clicking the title row shows all comments at once; at most 50 are projected per turn, and the excess is not shown.
- `fileChanges` and `fileService.checkFilesExist` are not called. The target file is read only after the click, by the Preview Pane through the current workspace service.
- Copy and session search use only the visible body, and must not match or copy the hidden raw directive syntax; the first version does not add the title/body that exist only in cards or the Review comment area to session full-text search.

## Rollout semantics

| Switch | Body | Cards | Reason |
| --- | --- | --- | --- |
| `false` (default) | Keep the current raw directive | Not shown | Compatible with Desktop Agents already started that may still output directives, so comments are not silently dropped |
| `true` | Hide the complete valid directive; a half-streamed one does not flash | Shown | Rollout users get a structured review experience |

If it is later required that "the raw directive is never shown even when off", the same capability switch must also control the Desktop context's directive output requirement; hiding only in the Renderer without controlling the Agent output is unsafe.

Phone `/remote` has two workspace bridge assembly paths, the external relay and token/WebSocket, and both must turn it on explicitly;
the ordinary Web Server and home-only entries that do not carry session body keep the default off. The switch only controls the Renderer's derived display of the same persisted
Assistant row, does not enter the Host, relay or snapshot, and does not change the `web-remote-replayable` recovery semantics.

## Card UI

```text
┌──────────────────────────────────────────────┐
│  [>] 4 条评论                                  │
├──────────────────────────────────────────────┤
│              默认折叠，点击标题行展开          │
└──────────────────────────────────────────────┘
```

- The outer layer and the Git status card uniformly use `bg-card border-border rounded-xl shadow-none`; title hover uses `bg-hover`.
- The top uses a localized comment count (such as `2 comments` / `2 条评论`), no longer showing the separate "Code review" (代码审查) and count as two title segments; it shows `>` by default, and clicking the title row expands all comments and changes to a downward indicator.
- Each card may take only one line: `priority → title → path:range`, with no right-side arrow; an overlong title and path are truncated in their own segment, and the path uses the ordinary UI sans font, not a monospace font.
- The expanded list uses `border-t border-border`; each item consists of an outer `bg-background/50` base surface and an inner `hover:bg-hover/30` clickable row, keeping the same background layering as the Git file rows. No divider is added between rows.
- The card does not show `body` in the Assistant body, to avoid mixing review text with ordinary answers; `body` is shown in the existing code comment style only after the `code-review` CodeViewer opens.
- Card text is explicitly selectable. A same-card text selection formed by dragging does not trigger navigation; clicking blank space, a click that forms no selection, and keyboard Enter/Space still open the Review.
- The title, priority, line range and body of the `code-review` source all come from this Renderer-local source; the CodeViewer comment block shows only the line range and body consistent with the user comment, while title/priority stay expressed by the card. Nothing is written to Git, the session snapshot or the Composer comment store.
- P0-P3 use text badges, with color only as an aid and never the sole source of information.
- If the title already starts with the same `[P0]`…`[P3]`, the duplicate prefix is removed at display time, and the raw data is unchanged.
- The whole row is clickable and supports keyboard Enter/Space; on a narrow phone screen it still stays single-line, keeping the review list compact through segment truncation rather than wrapping.
- Cards render separately from Assistant Preview Cards, sharing no count cap, file validation or click routing.

## Code Review Source and navigation state machine

A click produces a Renderer-local `CodeViewerSource`; no new top-level side-pane type is added:

```ts
interface CodeReviewAnchor {
  requestId: string;
  title: string;
  body: string;
  priority?: 0 | 1 | 2 | 3;
  startLine?: number;
  endLine?: number;
}

interface CodeReviewCodeViewerSource extends CodeViewerWorkspaceScope {
  type: "code-review";
  title: string;
  path: string;
  review: CodeReviewAnchor;
}
```

```text
card click
  -> 构造 CodeReviewCodeViewerSource（path + workspace scope + review）
  -> openCodeViewerSidePane()
  -> Preview Pane 使用 workspace-scoped fileService.readTextFile()
  -> 合法行范围：复用 CodeViewer selectedLines + CommentAnnotation
  -> requestId 变化：滚动到目标行
  -> 无行号或越界：在代码区顶部展示同样的只读评论样式
```

- The directive's file path is still resolved by the card builder into an absolute path inside the workspace; `workspacePath` is used for file reading and display, and tab isolation uses `workspaceKey = workspaceIdentity?.trim() || workspacePath`.
- The `code-review` tab key uses `workspaceKey + code-review + path` and does not contain `requestId`: another comment on the same file reuses the same tab and updates the anchor; ordinary `file` tabs and `code-review` tabs stay separate.
- With a legal line number and a range within the file: highlight `startLine...endLine`, and show the existing `CommentAnnotation` after the end line; the comment keeps scrolling with the code, and when `requestId` changes the vertical scroll is adjusted so the comment sits near the lower edge of the viewport, while keeping the current horizontal scroll position.
- With no line number: open the file and show the same read-only comment block at the top of the code area, without faking line numbers or highlights.
- Line number beyond the file range: still open the file and show the comment at the top, without faking a highlight, and hint that the target line does not exist.
- File does not exist: follow the Preview Pane's workspace-scoped read error; do not refresh Git, and do not fall back to Git Review.
- Markdown/HTML show source in `code-review` mode; binary/too-large files follow the Preview Pane's existing error states.
- Model comments are passed to the CodeViewer only as temporary read-only data inside the source; `useCodeCommentPreviewStore` is not read or written, and no gutter, box-select, add or delete comment interaction is provided.
- Desktop local/remote and phone `/remote` share the existing code-viewer side pane / overlay; both phone workspace bridge Roots turn on the capability explicitly just like Desktop. For remote, the correct workspace service is chosen through the `workspaceIdentity` and `workspaceRemoteSessionId` carried by the source, and the delivery/replayable state does not change. The ordinary Web Server entry keeps using the capability default `false`.

## UI Surface Matrix

| Scenario | UI entry | Display owner | gating | Click/submit | Authoritative state | Mode boundary | Must isolate |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Assistant body | `AssistantTextRowView` / `MessageResponse` | Pure projection of the raw row | feature flag + directive validity | None | session row text | desktop continuous and mobile replayable rebuild by the same rule | Do not modify the row/snapshot |
| Review cards | `AssistantCodeCommentCards` | turn-local derived model | latest terminal row (complete / interrupted), 50 cap | Opens `CodeReviewCodeViewerSource` | No independent persistence | Phone uses the existing side-pane overlay | Do not take file preview quota, do not write the Composer store |
| Read-only Code Review | `PreviewPane` / `CodeViewer` / `CommentAnnotation` | source.review + workspace file content | workspace scope + file read; line range decided by actual content | Reuse the code-viewer tab, update the anchor and scroll | workspace-scoped File Service | local/remote service injection differs, UI semantics are the same | Do not read or write Git, do not create Composer comments, do not switch workspace |

## Impact brief

| Rank | Relation | Conclusion |
| --- | --- | --- |
| must-inspect | raw Assistant rows -> Markdown projection | Directive deletion must not break GFM, streaming tolerance, copy and search |
| must-inspect | turn projection -> code-comment cards | Shown on the latest terminal row; streaming hides only the unclosed tail, cold resume rebuilds deterministically |
| must-inspect | card click -> Code Review source | Source key, workspace service, read-only comment adaptation and line location belong to one navigation transaction |
| should-inspect | Desktop context prompt | When the rollout is off it may still output directives, so they must not be silently deleted |
| conditional | remote/mobile | Reuses the workspace-scoped File Service and the existing code-viewer overlay, without changing replayable recovery |
| invariant-only | Composer code comments | The store/event for the user attaching code comments to the Agent is not reused or modified |
| invariant-only | Assistant Preview Cards | Do not call fileChanges/stat, do not share the 15→10 quota; code-comment reads the target file only after the click |

The current tool environment has no codegraph; the impact analysis uses feature graph declarations, exact source callers and focused tests as evidence; after implementation, update the graph code seeds and run the full graph validation.

## Cases and pruning

| ID | Setup | Action | Assertions | Status |
| --- | --- | --- | --- | --- |
| ACC01 | Switch on, a complete turn with two legal directives | Render and box-select card text | The body has no raw syntax; cards show priority/title/path/range on a single line in order, without body; text is selectable and box-selecting does not trigger navigation | accepted |
| ACC02 | The target file and a legal line range exist in the workspace | Click a card | Opens the `code-review` CodeViewer, highlights and scrolls to the target range; shows body read-only in the existing comment style; no add/delete interaction and no write to the Composer store | accepted |
| ACC03 | Switch off | Render the same text | No card shown, the raw directive stays as is | accepted |
| ACC04 | streaming half-way, closed directive, complete, interrupted, failed | Advance the state | A streaming half does not flash; no card during streaming; cards appear only on complete/interrupted; failed whole turn and an invalid terminal state restore the body | accepted |
| ACC05 | A persisted historical turn | cold resume / virtual row remount | Rebuilds the same body and cards from row text, with no new RPC | accepted |
| ACC06 | The file has no Git change, no line number, line number out of range, file missing, or several comments on the same file | Click | Git state does not affect opening; with no line number/out of range the read-only comment is shown at the top, with a hint when out of range; a missing file shows a read error; the same file reuses the code-review tab and updates the anchor, without switching workspace | accepted |
| ACC07 | The Desktop Host has persisted a terminal turn containing a legal directive, the phone hydrates through the external relay or token/WebSocket `/remote` bridge, and switches the local/remote workspace | View the same turn and click a card | Both phone bridge Roots turn on the capability; the body does not leak the raw directive, and cards are deterministically consistent with Desktop; after switching workspace it stays on and navigation keeps `workspaceIdentity` / `remoteSessionId`; the ordinary Web Server entry stays off | accepted |

Pruning: the first version does no Git diff or historical diff snapshot; it does not take the full permutation of desktop/web/mobile with all priority/path/source; Windows/UNC paths are covered by focused tests, and Desktop local serves as the representative of the first window E2E. The E2E fixture only needs to prepare workspace code files that really exist/are missing, requires no Git change, and does not fake the file existence check at card generation time.

## Main implementation files

- `packages/ui/src/lib/assistantDirectiveParser.ts`
- `packages/ui/src/lib/assistantCodeComment.ts`
- `packages/ui/src/AssistantCodeCommentFeatureProvider.tsx`
- `packages/ui/src/AssistantCodeCommentCards.tsx`
- `packages/ui/src/lib/codeViewer.ts`
- `packages/ui/src/lib/workspaceSidePane.ts`
- `packages/ui/src/PreviewPane.tsx`
- `packages/ui/src/previewPaneCodeReview.ts`
- `packages/ui/src/previewPaneContent.tsx`
- `packages/ui/src/previewPaneCodeContent.tsx`
- `packages/ui/src/components/ui/code-viewer.tsx`
- `packages/ui/src/v4/ConversationRowView.tsx`
- `packages/ui/src/v4/ConversationTurnGroup.tsx`
- `packages/ui/src/v4/conversationRowContext.ts`
- `packages/ui/src/v4/SessionPane.tsx`
- Deletion of the old Git navigation callback wiring in `packages/ui/src/App.tsx` and app-shell
