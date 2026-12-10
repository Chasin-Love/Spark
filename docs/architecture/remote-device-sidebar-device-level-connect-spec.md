# Workspace Recovery Entry After a Device Comes Online

The old sidebar device group headers and connect-and-chat UI are replaced by [flat project navigation](../remote/project-first-remote-navigation-spec.md).
Entries with a directory restore the original project; entries without one pick a directory after a successful manual connect; when credentials, install or upgrade are needed, the single wizard takes over, keeping the original intent.
Presentation depends only on the [unified five states](remote-device-connection-ux-spec.md); the old four states and pending→offline rules are no longer maintained.

## C3 Device-Online Recovery Gate

The effective rules for this item are centralized in [Renderer reattach](../remote/desktop-remote-session-renderer-reattach.md):
On cold start the Host picks silent-connect candidates by the device's last-7-day `lastOnlineAt`; once the device is online, the Renderer reattaches all projects under that Source in the current window
that are open, disconnected and have a stable identity, without filtering again by workspace age or last connected state.
Same-cycle dedup, terminal close, user-initiated disconnect and late-result boundaries are all maintained by that spec.

Historical RDUX-12/13/14 are the old device-group-header regression numbers, not the later same-numbered UX implementation tickets; the original records are kept,
and old connect-and-chat assertions must not substitute for current navigation acceptance. Original root-cause logs, change lists and test records:

```bash
git show a17a875588b8d66c2bee49236292e174df651363:docs/architecture/remote-device-sidebar-device-level-connect-spec.md
```

This round only consolidates documents; it does not change the Host gate, data formats or desktop continuous / mobile replayable semantics.
