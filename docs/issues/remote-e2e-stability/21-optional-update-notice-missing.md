# After a compatible version connects, the device card is missing a deferrable update notice

Status: ready-for-human

Business baseline `d31e735905cf744e75a0a93548a80acabe871ae5`, test patch 07.
In batch `r3-server-20261011125749338-152f05`, `version-optional` failed at 214.2 seconds.
The version fixture uses the full current runtime and only changes the compiled version and compatibility metadata; it does not represent a real future version implementation.

## Run facts

First install was `3.15.1`, fixture install `3.16.0`, minimum=`3.15.0`. After connecting, A/B both restored new attachments;
the final remote stayed at `3.16.0`, with no forced downgrade. After waiting 30 seconds the device card still only showed connected, SSH,
the original A/B projects and the disconnect/edit/log entries, with no update notice or "later" button.
`version-policy.json` saved the two restoredProjects and the full optionalPanelText; this run already ruled out
the problem of reading a single frame too early right after the settings page mounts. The defer notice and the dedup assertion for re-mounting the settings page were not reached.

```text
Compatible higher Server version → original A/B restored → open remote device settings
  → within 30 seconds the card still shows no update notice → cannot verify "later" and dedup
```

## Contract and boundaries

[Device card update contract](../remote-connection-ux/13-settings-device-cards-and-updates.md) requires that optional updates
uses a neutral banner and "Later / Update", with no toast. The current compatibility check marks an endpoint with a different but compatible version as an optional update;
under this fixture version relationship, the update direction should be the desktop side, and it must not wrongly claim the remote must upgrade.
The settings card code already has the `upgradeTarget=controller` branch, but the current page does not receive or display the corresponding state.
Continue tracing the projection of the connection compatibility state to the device card; this round changed no business code and does not count normally restored projects as connection failures.

Evidence: the `version-optional` batch's `version-policy.json`, run logs and the failure recording.
