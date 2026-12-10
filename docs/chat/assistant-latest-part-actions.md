# Assistant Row Actions (current facts)

The assistant turn's action area provides copy, thumbs-up, thumbs-down, fork, and retry, and shows this assistant message's
creation time at the end. The action area only attaches after the last completed assistant text segment of a turn; when a turn has multiple text parts,
it is not repeated on intermediate parts.

## Behavior

- Copy copies the turn's merged assistant text, not only the last part.
- Thumbs-up / thumbs-down are mutually exclusive feedback. Clicking the currently selected one again clears the feedback; clicking the other switches directly.
- Feedback is written into the assistant message's `info.metadata.assistantFeedback` via V4 `setAssistantFeedback`
  (the transcript is the persistent authority), then the `AssistantFeedbackUpdated` event advances the live projection; cold recovery replays the same event after that message's
  parts. The projection writes the feedback onto the entity's last assistant text row, matching the
  latest row the UI reads. When a message has multiple text blocks (one block per row in both live and cold recovery), feedback never lands on an intermediate row.
- Feedback does not enter provider-visible history and is not injected into later Agent prompts.
- Whether Fork is available is decided entirely by the CLI-projected `row.actions.canFork`; a stable assistant
  row mid-running can also be allowed by the CLI stable resolver; the pane never guesses by phase itself.
- Retry sends V4 `retryTurn`, targeting the corresponding turn/row.
- Fork sends V4 `forkAssistant`; a successful ACK returns the child sessionId, after which the authoritative
  sessions/projection converges.
- The time comes from the CLI-projected `AssistantTextRow.createdAt` and expresses the message creation time, not this turn's work duration.
  Same day shows only hour:minute, yesterday shows "yesterday + hour:minute", earlier this year shows month-day and hour:minute, and across years shows year-month-day and
  hour:minute; invalid or non-positive timestamps are not shown, avoiding a 1970 placeholder time.

## Time source

```text
live ModelStreaming event.timestamp ──┐
cold message.info.time.created ───────┤
                                      v
                           AssistantTextRow.createdAt
                                      |
                            locale/timezone formatter
                                      |
                    completed assistant action toolbar
                         /                         \
          desktop hover/focus          mobile /remote 常显
```

Live continuous uses the CLI event time directly; cold hydration must pass the transcript assistant message's
`info.time.created` to the synthesized `text_start` event, never degrading into "session's first message time + synthetic sequence number". The events'
total order is still arbitrated by `sequenceNumber`; timestamps only serve display. Desktop continuous and mobile replayable
ultimately consume the same `row.createdAt` fact, each formatting it under the local locale/timezone.

## Feedback state chain

```text
desktop / mobile assistant action toolbar（本地先显示选中态）
                    |
                    v
        V4 setAssistantFeedback(messageId, entityId, feedback)
                    |
                    v
CLI 写 assistant message info.metadata.assistantFeedback（持久权威）
                    |
                    v
AssistantFeedbackUpdated ──► 投影：该 entity 的最后一个 assistant 文字行 row.feedback
                    ▲
cold hydration：在该消息的 parts 之后重放同一事件
```

Desktop continuous and mobile replayable both consume the same `row.feedback`.

## Display and accessibility

- The UI reuses `MessageAction`'s compact ghost/icon styling and semantic color tokens; the selected state keeps a clear background cue.
- Uses `aria-pressed`, localized labels, and a visible focus state.
- On desktop it shows on assistant turn hover/focus; mobile `/remote` has no hover, so the action area is directly visible and
  buttons are not wrapped in Tooltips, avoiding the first touch tap being swallowed by hover/portal.
- The time shows and hides with the action area, placed after all available actions; it is read-only metadata and adds no clickable area.
- The tap-select animation respects `prefers-reduced-motion`.

Implementation entry: `ConversationRowView.tsx` and shared test ids.
