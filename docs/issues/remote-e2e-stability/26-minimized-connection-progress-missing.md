# No progress card on the main UI after collapsing the connection wizard

Status: done

Business baseline `d31e735905cf744e75a0a93548a80acabe871ae5`, patch 09.
Batch `r3-server-20261011150809016-2aeaba`'s `three-screen` failed at 141.0 seconds.
The standalone TCP target had accepted the connection and sat mid-handshake; after clicking "collapse", it returned to the main UI and the project area was confirmed visible;
5 seconds later there was still no `remote-connection-minimized`. The recording shows a normal main UI and project rows, ruling out the precondition error of looking for the sidebar card only on the settings page.

The [three-screen wizard contract](../remote-connection-ux/10-three-screen-wizard-and-selection.md) requires showing ongoing progress in the project area after collapse,
keeping the failure result and allowing the wizard to resume.
The current `RemoteConnectionMinimizedProgress` returns null directly when there is no slot.container;
the source keeps the Slot definition and Root provider, but no current project-sidebar mount of `RemoteConnectionProgressSlot` was found.

```text
connection pending → collapse wizard → return to the project area
  → no progress container registered → no progress card, and no resume entry from that card
```

No business implementation changes this round. This result does not prove the connection was canceled; the later "background failure retained, resumable viewing, no redial" assertions
were never reached because the progress card was missing. The walkthrough case's background progress segment observed the same absence and must be recorded as a segment failure.

Evidence: the failed recording and logs of the above batch's `three-screen`; the patch 08 walkthrough's `index.json` keeps the background progress segment failure.

## 2026-10-20 recheck: the original sidebar target has been replaced by a new contract

Upstream `08b88d058f`'s [background connection and explicit resume](../remote-connection-ux/22-background-connection-and-explicit-resume.md)
explicitly moves the progress hosting into the settings device card or the unfinished-connection item, and removes the old sidebar slot. The sidebar position this ticket originally required no longer applies,
so it should not stay an open business defect; the old batch failure records are kept.

The latest staging `52cd1bc1d3`'s `r3-server-pending-52cd-b-pending-uiwalkthrough` completed 45 evidence groups
with no segment errors. Groups 34/35/36 show the settings page's background progress, background failure and the failure details after the user clicks.
This proves the current hosting position and explicit resume path work; it does not mean the old sidebar entry is back. The test screenshot notes were updated to the settings page in sync,
and strengthened with direct assertions for card positioning inside the settings content area and "no auto bounce-back".
The strengthened `r3-server-pending-52cd-c-pending-uiwalkthrough` passed 1/1, with no segment failure across the 45 evidence groups;
no skips, retries, missing fixtures or title response protocol errors. The case still awaits manual review; this pending pass does not count as promotion.
