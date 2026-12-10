# Activity display controller contract

\`createMarketingTouchController\` is a sync factory. Each controller exclusively owns its banner/dialog, generation, pending resources, and action state. Query, prepare, report, execute, and refresh are injected by the caller; the UI observes the same store and does not keep its own confirmed-activity list.

```text
User action -> close current display and void old queries -> execute action -> async report confirm
                                              └-> claim success -> refresh eligibility
```

External links, navigation, and copying do not change eligibility and do not refresh immediately, avoiding re-querying and reopening the old activity before the async confirm. A later server-side drop can still be shown. dispose voids unfinished queries and releases resources; old receipts must not reopen the dialog.

The current E2E entry is \`packages/desktop/test/e2e/ui-shell/marketing/marketing-touch-delivery.test.ts\`. The original App unit tests are retired, and their controller race assertions no longer count toward coverage. This registration keeps the original entry and dependency direction.
