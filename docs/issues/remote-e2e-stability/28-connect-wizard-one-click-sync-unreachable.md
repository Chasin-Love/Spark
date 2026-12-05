# Connect Wizard "一键同步" ("One-click sync") Entry Unreachable in Current Flows

Status: needs-triage

Data sync ticket [14](../data-sync/14-route-legacy-sync-entries.md) changed the connect wizard "一键同步" ("One-click sync") dropdown to open the data sync dialog. During implementation we found: the project entry, settings entry and input entry all go to device management or the project editor after connecting, never to the directory step, so normal flows cannot reach this button. The entry is currently covered only by the unit test `remoteConnectionDialogContentLayout.test.ts`, with no E2E.

Open question:

- Remove the entry; or
- Make some connection flow re-enter the directory step, and add E2E.

This round (the data sync MR) keeps the entry, with behavior matching the other 5 entries.
