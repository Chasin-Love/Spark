# Sidebar "显示更多" ("Show More") Flicker Fix Notes

Corresponding spec: `docs/superpowers/specs/2026-09-11-project-sidebar-width-stability.md`.

## Facts that did not match expectations

- Restoring the old sections added `grid gap-3` without constraining the implicit column's minimum width. The old code's plain block layout had no such behavior. TaskTitleOverflowText's scrolling copy could then affect the parent column width, forming an "overflow → add copy → widen → no overflow → remove copy" layout feedback loop.
- In a control run on the local real renderer with zero mouse moves, the container width stayed 586px while the button width alternated between 637.695px and 1237.492px, with the title copy count changing between 0/2. After a temporary single-column constraint the button stabilized at 570px; restoring the original reproduced it. No task row set or database change is involved here.
- The original UI regression covered empty projects and few tasks, never triggering Grid intrinsic sizing with long titles; this change adds a real Electron pagination regression with an isolated HOME and 25+25 mixed long/short titles. The synthetic task index only serves layout; it creates no real CLI history and triggers no provider requests.
- With DevTools open during a run, agent-browser selected a new DevTools target on every `--cdp` call; the empty-sidebar results that followed were invalid. The comparison was redone after pinning the CDP page by Spark title and localhost URL, without misreading the target switch as a product unload.

## Verification

Before the fix, the pending E2E failed the section width assertion: 686.015625px overflow (1px tolerance). The implementation only adds `grid-cols-1` plus a Chinese rationale comment; it does not touch title measurement, pagination state or the data layer.

After the fix, a rebuilt run passed: `desktop-e2e-20260911045425289-p13513-f9e2908aae9f6465`. Two themes × normal/240px sections, four groups of 146 samples each: no horizontal overflow, button width jumps of 0, max centering error 0.00390625px; both sections paginated 20→25 successfully. 12 related unit tests, root typecheck, typecheck:e2e, fixture check and lint (48 pre-existing warnings / 0 errors) passed; architecture baseline/new/violations are all 0. Mobile uses the same container CSS; this round only verified the narrow-container layout and does not claim mobile relay end-to-end coverage.

The code adds 151 E2E lines and deletes 1, net +150; the production change is only the single-column constraint and the rationale comment. No project/task data owner, sync path or database changed.
