# Remote devices settings page font is smaller than other settings pages

Status: ready-for-human

Belongs to: [01 triage record](01-ticket-triage.md). Ticket: ZCT-2112858863014739968. Line numbers follow `v3.16.2`.

## Symptom

A Windows user reported "why is the text inside remote devices so small". In the screenshot the page title is about 30px (equal to `text-ui-settings-title-lg` under the default `--ui-font-size: 14px`), showing the user is on the default font size and 100% zoom; body and description text are clearly smaller than on other settings pages.

## Confirmed (code)

| Element  | Remote devices page (`packages/ui/src/settings/SourceServerManagementPanel.tsx`) | Shared `SettingsRow` (`settings/SettingsPageParts.tsx`) |
| -------- | ------------------------------------------------------------------------ | ------------------------------------------------------ |
| Page description | `:715` `text-ui-sm` (12px)                                    | —                                                      |
| Group title | `:1632` `text-ui-base` (14px)                                         | —                                                      |
| Row title  | `:1640` `text-ui-sm` (12px)                                              | `:133` `text-ui-base font-medium`（14px）              |
| Row description | `:1645` `text-ui-xs` (10px)                                       | `:135` `text-ui-base`（14px）                          |
| Empty state | `:1675` `text-ui-sm` (12px)                                            | —                                                      |

- This file has 16 `text-ui-xs`, 16 `text-ui-sm` and 5 `text-ui-base` uses; other panels under the settings directory mostly use `text-ui-base`.
- DESIGN.md: `text-ui-base` is for body text, main UI text and section titles; `text-ui-sm` is for auxiliary descriptions; `text-ui-xs` is only for shortcuts, badges, counts and very weak metadata. Using `text-ui-xs` for row descriptions deviates from the role semantics.
- Origin: `749d0325b9` (2026-08-23, aligning the R3 remote UI per the prototype audit) introduced the compact font sizes; only colors changed since. Not a 3.16.2 regression.

## Needs confirmation

Whether the remote devices page's compact typography is an intentional design to keep. If not, align to DESIGN.md roles: row titles, page description and empty state to `text-ui-base`; row descriptions to `text-ui-sm` or consistent with `SettingsRow`; `text-ui-xs` reserved for badge/count-type elements. Change classes only, not structure.

## 3.16.3 status

`v3.16.2..HEAD` did not change this file. Unfixed.

## Verification requirements

Purely visual adjustment: visual verification on desktop and narrow screens, light/dark themes, 14/16px UI font sizes; sync the assertions of any remote device card related E2E (if any).
