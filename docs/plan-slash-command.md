# Composer plan mode quick entry

## Goal and interaction

`/plan` is the search term for the 「计划模式」 (Plan mode) action in the input box list. Selecting it equals turning on the toolbar's standard Plan switch.
The list shows the localized name 「计划模式 / Plan mode」 and the description 「开启计划模式 / Enable Plan mode」, with no command argument syntax.

| Action | Result |
| --- | --- |
| Typing `/plan` | Shows the plan mode action without changing the current mode. |
| Selecting with Tab, Enter or click | Turns on standard Plan; only removes the current slash search token, closes the list and keeps input focus. |
| Selecting again while Plan is on | Stays on, never toggles off. |
| Other body text, attachments or structured context present | Kept as-is, never auto-sent. |
| Escape closes the list or nothing selected | Mode unchanged. |
| Sending raw `/plan` or `/plan <text>` after the list closes | Sent as plain text, keeping the original text and current mode, with no hidden parsing. |
| Exiting Plan | Uses the existing toolbar switch or the Plan badge's close button. |

## Single state and execution path

```mermaid
flowchart TD
  A[plan mode selected in list] --> B[handleDraftSwitchMode: plan]
  T[toolbar turns Plan on] --> B
  B --> C[current Composer Draft: planEnabled=true]
  C --> D[user separately sends body and attachments]
  D --> E[standard Submission freezes config]
  E --> F[standard sendText and Plan runtime]
```

List selection only edits the current Composer Draft, keeping the permission mode; it sends no prompt, creates no user row, and does not change a running Agent early.
Repeated selection is idempotent. New drafts, existing conversations, desktop and phone use the same action; read-only surfaces offer no executable entry.
Sending, queueing, failure recovery, Plan tool restrictions and ExitPlanMode keep following the standard Plan contract.

## Catalog and cross-platform boundaries

Plan mode is provided by the App's local list action, no longer broadcast by the CLI as `/plan [task]`.
`plan` stays a reserved name so custom commands cannot take over this entry; a same-named command broadcast by an old Agent must not shadow the local action.
Skills and subagents keep their own list entry types, and an exact plan search selects the plan mode action first.
No wire command, protocol field, config copy or Plan-specific send branch is added.
desktop continuous and phone remote replayable reuse this Composer behavior; transport and restore boundaries are unchanged.

## Acceptance

- All three selection methods only turn Plan on, never send; body, attachments, context and focus are kept.
- New drafts, existing conversations, repeated selection, Escape and raw-text sending have regression evidence.
- The standard send carries planEnabled; the provider receives body and attachments and enters the standard Plan runtime.
- The CLI catalog no longer offers a Plan command, and a custom same-named command cannot take over the entry.
