# 19: add an existing remote project

Status: done

**Parent:** [#15 - project creation separated from remote connection management](15-project-device-selection-and-connection-management.md)

**What to build:** after picking a remote device in the new project form, the user can browse and add an existing project through "add an existing project on this device...", continuing to access its tasks locally. This path is clearly separate from creating a new project, and going back keeps the unsubmitted new-project draft.

**Blocked by:** [#18 - direct project creation and existing device selection](18-direct-project-creation-and-device-selection.md). This ticket needs that form, the selected device and the full path of explicit in-project connection.

**Spec coverage:** Q9; RDUX15-15, RDUX15-16, plus the offline connection, waiting and invalidation branches of RDUX15-07/18/20. RDUX15-23/24/25 cover this list's interaction and platform boundaries.

## Acceptance criteria

- [x] After the project form selects a remote device, the source folder area offers the secondary entry "add an existing project on this device..."; filling in the new project name or directory first is not required.
- [x] Clicking enters that device's existing project list inside the same dialog. An offline device connects within the current project flow, keeping the intent of picking an existing project; after credentials, install or retry succeeds, the original list continues, never entering project creation or the settings add page.
- [x] After the user picks a project from the list, only that project's local entry is registered, and its original tasks stay accessible; project creation is never invoked to simulate adding an existing project.
- [x] Different projects on the same device and directory keep distinct project identities and are separately selectable; adding the same project twice produces no duplicate local entry. The existing semantics of creating a same-directory project are not changed into auto-reuse.
- [x] Returning from the list restores the name, device and selected directory to the original creation draft; list loading, failure, cancel and retry never overwrite or submit that draft.
- [x] When an old remote only supports reading existing projects, browsing and adding still work; the read-only capability is not misreported as no projects, and unsupported creation is not allowed.
- [x] Switching devices, canceling the flow or invalidating the original intent before the list request returns: the old result must not replace the new device's list, add a project or trigger navigation; canceling only releases this round's resources, not the shared connection.
- [x] Explicitly opening/reconnecting an existing project keeps the original project identity and directory, never treated as another new-project draft; project history and task ownership are neither migrated nor deleted.
- [x] The list's keyboard selection, return focus, empty/error states, long names and paths work in Chinese/English, current light/dark themes and narrow windows; Web/phone follow the original Host capabilities.
- [x] Tests added before implementation, completing the end-to-end identity assertions and cancel verification below; the replaced entry and dead wiring are removed only after the existing entries are migrated and confirmed unused.

## Verification

- Prepare a project with existing tasks on a real remote, add it from the new form, read the original tasks, and assert the project ID, task ownership and local entry count; duplicate adds are asserted too, not just the project name appearing.
- Prepare same-directory different projects and an old remote's read-only capability; verify selection, dedup and the capability gate; follow the existing project service contracts and E2E organization.
- Delay the existing-project list or connection result, release after cancel or target switch, and verify the old result has no side effects; on returning to the draft, verify all original values.
- Implementation must pass typecheck, lint, architecture gates, affected unit tests, the corresponding Desktop E2E, and applicable shared UI / phone regression and visual checks; record the evidence boundary of real-remote and read-only compatibility verification.

## Scope and handoff

- No new path-based project dedup, remote project migration or task re-ownership logic. Only the entry and handoff are adjusted, reusing the existing remote project query and local entry registration capabilities.
- Background continuation and explicit resume of this flow land in [#22](22-background-connection-and-explicit-resume.md); this ticket's foreground return, cancel and late-result protection must be fully usable first.


## Comments

2026-10-12: completed the existing-project entry and foreground cancel boundary per Q9. ProjectEditor keeps the same creation draft, RemoteProjectList only reads the selected device and registers the entry with the original projectId after explicit selection; the old connection entry's creation path is kept through the compatibility wrapper. The read-only old end is verified in the UI and project service contracts: readable, selectable, registerable, with creation restricted.

Verification: root `pnpm typecheck`, `pnpm lint` (208 existing warnings, 0 errors), architecture gates, E2E type and fixture checks pass. This ticket's `--files` affected selection covered 661 test files; the Vitest main group of 657 files / 6367 tests and the Node audit passed; the 4 contracts for old-end/project storage and entries, 24 tests in total, passed. After merging #20, the 5-file 93-test focused regression for create/settings return/cancel and startup credentials passed.

Real SSH Desktop E2E passed 1/1: original project and task ID/ownership, two same-directory projects, entry ID/count unchanged after duplicate adds, return-to-draft, late list cancellation, and continuing the original list after an offline explicit connection all have assertions. Evidence: `packages/desktop/.e2e-artifacts/desktop-e2e-20261012110913073-p90850-7427869e2d36d636/`. 8 screenshot groups across Chinese/English x Zai Light/Dark x 1440/480px were checked. The geometry regression first caught the default grid row height of 48px not fitting 65px text (scrollTop=0); after switching to content row height, per-line boundary assertions and all screenshots passed; failure evidence is kept at `desktop-e2e-20261012110708521-p87877-215c3ab6cbef90b0`.

Evidence boundary: real SSH uses the current runtime; old-version binaries were not run separately, and the compatibility branches are verified by the existing legacy service fixtures and observable UI tests. WSL and real phones stay TODO per the user's request and are not marked passed. The new E2E remains manual-review/pending, not promoted or added to CI.
