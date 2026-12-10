# evidence directory notes (real-device evidence JSON, not committed)

This directory once held 17 redacted real-device probe / regression evidence JSON files from the Windows app frame surface fix period (2026-10-24 / 10-25), about 135k lines total. Too large and purely process artifacts (no code, test or script references them; only spec docs mention them), they have not been in git since 2026-10-25 and live only on this machine at `.tmp/windows-app-frame-surface/evidence/` (the same location as the raw material in spec §7.7).

File sha256 values match before and after the migration commit; to recover the original files, get them from git history before the removal commit: locate the commit with `git log --oneline -- docs/cua/evidence/`, then `git show <commit>:docs/cua/evidence/<filename>`.

Links in the specs that reference these files (`../2026-10-23-windows-app-frame-surface-spec.md`, `../2026-10-13-windows-harness-fixture-matrix.md`) have been changed to filename notes. E-numbered facts follow the spec text; the redacted JSON is only a record of that run's trajectory, and its HWND/PID/TID values **must not be hardened into later test selectors**.

## Migrated-out file list

| File | Content |
| --- | --- |
| `2026-10-24-windows-surface-independent-probes.json` | independent probe round (P numbers) |
| `2026-10-24-windows-surface-followup-probes.json` | follow-up round (R numbers) |
| `2026-10-24-wgc-secondary-window-probes.json` | WGC comparison round |
| `2026-10-25-windows-frame-harness.json` | step 2 capture pipeline real-device evidence |
| `2026-10-25-windows-panel-harness.json` | step 3 panel real-device evidence |
| `2026-10-25-windows-menu-harness.json` | step 4 menu real-device evidence |
| `2026-10-25-windows-operation-harness.json` | step 5 operation association real-device evidence |
| `2026-10-25-windows-receipt-boundary-harness.json` | step 6 receipt boundary real-device evidence |
| `2026-10-25-windows-real-notepad.json` | real app: Notepad |
| `2026-10-25-windows-real-explorer.json` | real app: Explorer |
| `2026-10-25-windows-real-shotcut.json` | real app: Shotcut |
| `2026-10-25-windows-real-zotero.json` | real app: Zotero |
| `2026-10-25-windows-real-notion.json` | real app: Notion |
| `2026-10-25-windows-real-wps.json` | real app: WPS (including stop point) |
| `2026-10-25-windows-real-followup-regression.json` | real-chain fix regression |
| `2026-10-25-windows-real-chain-regression.json` | real-chain fix regression (48 groups) |
| `2026-10-25-windows-native-classification-regression.json` | native classification fix regression (49 groups) |
