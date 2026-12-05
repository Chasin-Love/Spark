# Remote UI Design Entry

The old device grouping, five-step wizard, four-state colors and manual model sync designs are retired. The current contracts are maintained in these documents:

- [Connection UX](../architecture/remote-device-connection-ux-spec.md): three-screen wizard, unified five states, errors, device cards, logs and accessibility.
- [Project navigation](../remote/project-first-remote-navigation-spec.md): flat projects, details, in-place reconnect and navigation recovery.
- [Design spec](../../DESIGN.md): semantic tokens, font sizes, dimensions, themes and accessibility.
- [Provider Provisioning](../remote/provider-provisioning.md): local editing and automatic distribution, no remote model editing or manual sync entry.

The remote no-project chat UI is decommissioned; historical data is kept. The project online icon and disconnected state use neutral presentation,
"需要处理" ("needs attention") uses warning; the full priorities live only in the UX five-state table.

The prototype was not committed to the repo and cannot serve as replayable verification evidence. Historical §20, RUI-SIMPLE numbering, reviews and old open questions are in the pinned snapshot:

```bash
git show a17a875588b8d66c2bee49236292e174df651363:docs/design/r3-remote-ui-redesign.md
```

All remaining open items are in the [R3 open issues ledger](../architecture/r3-source-server-remote-open-issues.md),
and actual runs plus pending states are in the [coverage matrix](../testing/conversation-session-e2e-coverage-matrix.md).
