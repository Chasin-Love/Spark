# Sidebar "显示更多" ("Show More") Text

2026-09-15: the project sidebar pagination entry uses the same `text-ui-base` font size as task titles and the "暂无任务" ("no tasks") empty state, scaling with the interface font size setting. The default text color matches the empty state, `text-foreground-subtlest`; on hover and keyboard focus-visible it uses `text-foreground`, with the background staying transparent.

The existing `ProjectTaskRows` renders the entry, keeping text indent and pagination click behavior; plain lists add 5 items per click, and the pinned list keeps its original expand/collapse. Only display tokens change; no new state, IO, protocol or migration. Desktop and mobile Web share this component and theme tokens; the continuous/replayable transport boundary is unchanged.

## Acceptance

The isolated index fixture writes full task metadata while the Host is stopped and verifies the in-project task count after restart; it does not write the DB while running plus refresh the Renderer to assume the Host reloaded history.

`VP-MORE-01` (accepted/pending): a real Electron renderer with an isolated HOME prepares 6 tasks and an empty project, and compares the computed font-size of the entry, task titles and "暂无任务" ("no tasks"), plus the default colors of the entry and the empty state; light/dark themes, 1200/390px widths and 14/18px interface font sizes all stay consistent. Real mouse hover and keyboard focus-visible show a brightening response; clicking expands from 5 to 6 items and hides the entry. Screenshots and style samples are saved, with no provider requests; narrow-screen simulation does not stand in for mobile shared-host or Windows/Linux real-machine verification.

## Verification results

Before the fix, Electron measured the entry at 12px and titles/empty state at 14px, with inconsistent default colors; the case failed on the font-size assertion. After the fix, `desktop-e2e-20260915123224650-p53861-1395a2f25af8019d` passed 1/1, with all 8 computed style groups, hover/focus and 5→6 pagination passing; screenshots and `show-more-styles.json` are kept in that run directory. Stays pending.

`typecheck`, `typecheck:e2e` and format checks pass; lint shows 47 pre-existing warnings, 0 errors. The HEAD incremental architecture check shows 0 violations; the default-branch check still has the pre-existing `root/resolveConversationWorkspaceTarget.ts` unmanaged-new-file, not introduced by this change.
