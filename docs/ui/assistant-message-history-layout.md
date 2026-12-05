# Assistant Message History Layout

> **Historical status**: this document records the pre-V4-migration `ChatMessage` DOM design, not the current implementation spec.
> Current assistant content is rendered by `packages/ui/src/v4/ConversationTurnGroup.tsx` and
> `packages/ui/src/v4/ConversationRowView.tsx` by projection rows/render units.

## Goal

Adjust the assistant message DOM structure so a single `.is-assistant` can reliably distinguish "historical segments" from the "latest segment" inside, letting styles and behavior work per layer.

## Historical structure

- `packages/ui/src/ChatMessage.tsx`
  - `.is-assistant` is still the root container of a single assistant message
  - while the task runs, all segments are uniformly wrapped in `.history-message`
  - after the task ends, only the last plain text response `content part` is promoted from history to `.latest-message`
  - `.history-message` is now carried by `Collapsible`
  - while the current turn runs, the history area is force-expanded and cannot be collapsed, with trigger copy `Working for ...`
  - after the current turn ends, the history area is collapsed by default and can be expanded manually, with trigger copy `Worked for ...`
  - the promoted last plain text response hangs after `.history-message` as the latest segment
  - `MessageChangeSummaryPanel` keeps hanging at the tail of the assistant container, never entering `.history-message`

## DOM semantics

```html
<div class="is-assistant">
  <div class="history-message">
    <button>Worked for 1m 18s ></button>
    <div>...</div>
  </div>
  <div class="latest-message">latest part</div>
  <div>change summary</div>
</div>
```

## Constraints

- `.history-message` only renders when historical segments exist
- a single-segment assistant message stays as-is, with no extra empty container created
- `latest-message` only carries plain assistant text responses, never thought or tool blocks
- `change summary` still belongs to the current assistant message, but is semantically independent of the history/latest layering
- Work duration uses natural unit spacing per language: English numbers hug their units (e.g. `Worked for 7m 30s`), Chinese keeps a space between number and unit (e.g. `已工作 7 分 30 秒`); multiple duration fragments are uniformly separated by one space
