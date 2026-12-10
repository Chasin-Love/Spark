# The version gate details do not say the desktop app should be upgraded

Status: ready-for-human

Business baseline `d31e735905cf744e75a0a93548a80acabe871ae5`. The version fixture uses a compiled version metadata variant of the current runtime,
Server=`3.16.0`、minimum=`3.16.0`，Desktop=`3.15.1`。

## Run evidence

Patch 07's Host log explicitly rejects the project connection: `ZCode Desktop 3.15.1 must be upgraded to at least 3.16.0`.
The main page only shows "Action required / please view the details and retry after handling as prompted". The test then filled in the real details interaction.

Patch 08, batch `r3-server-20261011143037600-31012b`'s `version-controller-required`
failed after 223.4 seconds. The banner's "Details" was clicked and the visible technical details were expanded; the dialog text still only had
"Action required / update needed / please view the details and retry after handling as prompted", with no desktop app, required version or corresponding action.
The recording matches `controllerGuidance`; the test problem of "scanning the main page without opening the details" has been ruled out.

```text
Host correctly rejects the old Desktop → the main UI asks to view details
  → open details → still tells the user to view details, without naming what to upgrade
```

The same page's path label directly shows `workspaceSidebar.projectPath`, also a visible copy gap.
The final remote version stayed at `3.16.0`; the later assertion that the original archive SHA is unchanged was not reached, so the version field is not treated as full archive verification.

## Scope of handling

Keep the correct compatibility gate, and pass the existing controller upgrade direction, minimum version and executable action to the current project details UI.
Do not downgrade the remote, and do not leave the user guessing inside a directionless "update needed". Recorded separately from
[missing optional notice for compatible versions](21-optional-update-notice-missing.md); no business code changed this round.

Evidence: patch 07's `version-controller-required` Desktop log; patch 08's same-named case's
`version-policy.json`, failure recording and log.

## Comments

The 2026-10-17 promotion replay `r3-server-promotion-20261016-shape-current-version-controller` used Desktop 3.16.0 and a synthetic Server/minimum 3.17.0. It first closed the blocking wizard for manual connection, then really clicked the banner's "Details", ruling out overlay click interception. The details now add "the remote device is incompatible with the current Spark Desktop version and must be upgraded first", but still do not say the desktop app should be upgraded, nor give the minimum version or corresponding action. The copy has changed compared to the old evidence, but this issue cannot be closed on that basis. The final remote version stayed at 3.17.0; the archive SHA assertion came after the details failure and is not counted as passed this round; the optional update branch passed in a separate replay.
