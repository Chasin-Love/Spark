# AskUserQuestion Mobile Question Dialog Display

## Background

The AskUserQuestion / elicitation panel header used to truncate the question text to one line to stay compact, with a hover title as fallback. On desktop the full content was barely viewable this way, but mobile Web remote control has no hover, so users directly perceive it as "the question is not fully shown".

Mobile further has a viewport-height problem: long questions and many options occupy most of the screen, and when the user needs to check context temporarily, closing the blocking question dialog must not be possible only by submitting or ignoring.

## Plan

- The panel question area uses `<tag> <question>` order: tag first, question right after.
- On desktop the question is not single-line truncated; it must wrap naturally to show the full text.
- On mobile a long question is limited to 4 lines by default, with an "expand question / collapse question" button; after expanding, the full stem is readable.
- The mobile dialog as a whole offers a "collapse question dialog / expand question dialog" button. Collapsed, only a compact summary line, the question number and the expand button remain, hiding the option area and bottom actions so the user can check context.
- Collapsing only affects the current client UI state; it does not answer, cancel or modify the AskUserQuestion request; after re-expanding, the user continues with the original options and draft.
- The question text uses `leading-6`, ensuring enough line spacing after wrapping; option answer text keeps a compact height.
- The question body keeps the native `title` as a desktop copy/hover aid, but it must not be the only full reading path.
- A long header can still be shown compactly with a Badge at the top, avoiding squeezing the paging control.
- Option text shows in natural reading order: title first, description right after. The text area does not use flex layout, avoiding the title and description being spread to positions that break reading order.
- This capability does not change AskUserQuestion's protocol, answer content, task flow or remote replayable/desktop continuous semantics.

## Acceptance

- A long question is fully readable on desktop without hover; on mobile it is fully readable via "expand question".
- tag and question show in order; the question does not use `truncate`.
- The question uses `leading-6`; option titles and option descriptions are unaffected by the question line-height adjustment.
- The paging control is not squeezed by a long question.
- The option title and description show in the same text flow, the description wrapping naturally after the title.
- Mobile can collapse the whole question dialog and re-expand from the collapsed summary, without affecting the task flow or answer draft.
- The SSR output contains the full question's visible body and `title` attribute, preventing later regressions.
