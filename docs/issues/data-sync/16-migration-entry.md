# 16: Move the Migration Entry to the Data Sync Page

Status: done

**Parent:** [Data sync: push local config to remote devices](../../remote/data-sync.md)

**What to build:** The action row at the top of the data sync page has only a "Migrate" button; clicking it goes straight into the migration wizard's first step "Sessions", for importing into this machine from other AI tools. The standalone Onboarding entry at the bottom of the settings sidebar is removed. The migration wizard's welcome page is removed. All migration-related entries go straight into the wizard's first step "Sessions": the "Migrate" button on the data sync page, and the open after auto-detecting migratable content at first launch. The button at the bottom-left of the first step is "Cancel", which closes the dialog. The "Open guide" on the "General" page is unchanged and still opens the occupation guide. The first-launch职业引导流程不变。

**Blocked by:** [04: Tracer: data sync page and skill push](04-data-sync-page-skill-push.md)

## Acceptance criteria

- [x] The data sync page's top action row is right-aligned with only the "Migrate" button; "Export local / Import local" are not shown.
- [x] "Migrate" opens the migration wizard, straight into the "Sessions" step.
- [x] Remove the settings sidebar's Onboarding entry and its user behavior tracking call.
- [x] The "General" page's "Open guide" and its description copy are unchanged and still open the occupation guide.
- [x] When first launch auto-detects migratable content, it opens the migration wizard's "Sessions" step directly, skipping the welcome page.
- [x] Remove the welcome page and its dedicated visual components and copy; the guide dialog no longer has welcome / wizard views, and each step's enable condition no longer depends on view state.
- [x] "Cancel" on the wizard's first step closes the dialog; the "Previous / Next / Start migration / Done" behavior of other steps is unchanged.
- [x] The first-launch occupation guide flow is unchanged.
- [x] Remove no-longer-used Chinese and English copy keys; new copy is complete in both languages.
- [x] Tests before code changes; if there are onboarding-related specs, update them in sync.

## Verification

- Unit tests: the sidebar no longer shows the Onboarding entry; the "Migrate" button and first-launch auto-detect both enter the "Sessions" step; "Cancel" on the first step closes the dialog; the "General" page's "Open guide" still opens the occupation guide.
- Seam 3: Settings → Data sync → Migrate, assert entering the wizard's first step; after clicking "Cancel" the dialog closes.
