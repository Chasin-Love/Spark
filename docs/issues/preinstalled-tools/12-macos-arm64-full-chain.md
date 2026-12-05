# 12 - Local macOS arm64 real-resource full-chain acceptance

Status: done

## Parent

[Preinstalled tools](../../preinstalled-tools/README.md)

## What to build

On this machine, walk the complete user flow with five real macOS arm64 resources: automatic preparation, Agent use in the original session, toggle switching, upgrade, deletion. Passing this ticket is the development-phase delivery gate.

- The test build's catalog points at a local loopback service hosting the five real resources.
- Rewrite the real-loopback candidate to cover these scenarios:
  - The automatic preparation order is Python → qpdf → Pandoc → Poppler → LibreOffice.
  - Preparation completes only after the Bash snapshot is built, and the original session's next command uses the preinstalled version (PT-13).
  - Each of the four plugins runs one main flow, all using `zcode-python` (PY-01).
  - Convert and recalculate with a real Word file, PPT, Chinese samples, and a formula workbook (LO-02, LO-03, LO-05).
  - pdf2image uses the preinstalled `pdftoppm` (PP-03).
- For every tool, turn the switch off and on again (PY-02, PP-05, PD-02, QP-02, LO-06).
- Upgrade one tool to a new `resourceId` (PY-07 or another tool); then delete the tools one by one.
- Guidance and fallback:
  - Rerun once after LibreOffice preinstall fails (LO-07).
  - Show guidance when neither preinstalled nor system is available (LO-08, PT-15).
  - Use the system version when the tool is already installed (PT-16).
- Update the [case catalog](../../conversation-session-case-catalog.md) and the coverage matrix. Write each resource's measured download bytes and install bytes into the "size" section of its tool spec.

## Acceptance criteria

- [x] The real-loopback candidate replay passes. The evidence records the App version, each resource's `resourceId`, and the system architecture. The candidate stays pending review.
- [x] Every scenario listed above has pass evidence. Scenarios not covered are listed honestly, not written as passed.
- [x] Before and after the calls, the app signature stays valid; the user's default LibreOffice config is unchanged (the parts of LO-04 and LO-09 verifiable on this machine).
- [x] The case catalog, coverage matrix, and the sizes in the tool specs are all updated.

## Blocked by

- [04 - Keeping old versions on upgrade and startup cleanup](04-upgrade-and-startup-cleanup.md)
- [05 - The per-tool "Agent uses the preinstalled version" switch](05-agent-use-switch.md)
- [08 - Document plugins switch to the preinstalled Python](08-plugins-use-zcode-python.md)
- [09 - Python resource](09-python-resource.md)
- [11 - Poppler resource](11-poppler-resource.md)

## Verification

- Replay the desktop E2E candidate on this macOS arm64 machine, saving evidence per the [E2E case lifecycle](../../../.agents/skills/e2e-case-lifecycle/SKILL.md), without promoting.
- Failed batches keep their original records; a successful rerun must not be rewritten as a first-time pass.

## Verification startup boundary

This candidate launches the real App standalone first, then lets ChromeDriver connect; the download barrier guarantees resources finish installing only after the connection. A single runner owner handles startup, failure cleanup, exit, and restart; the existing Electron bridge and exit barrier are reused, and other candidates' default behavior is unchanged. This approach is based on the contrast between the local driver startup context and standalone startup; it does not prove causation by kernel blocking or the provenance attribute, does not delete attributes, does not relax resource run checks, and does not replace 13's native security acceptance.

## Comments

- This ticket only changes the acceptance fixture, the runner's per-case startup isolation, and the case/spec records, not the product install, switch, rewrite, signature policy, or check timeouts. Repeated deletion of an old session must not end the new App; the operation closure binds the browser, avoiding config/spec loader instances each saving their own owner.
- The start point is the integration commit `bd0fb4404a5eda124c646ed679cb58abf4485be3`; freshness passed at kickoff and pre-commit, and integration was confirmed not to have advanced before committing. The candidate stays `manual-review/pending`, not promoted; the official catalog keeps its original state.
- GUI supplementary verification used the real system LibreOffice, a standalone test profile, and document copies. The native UI's Chinese unsaved marker, visible window, full AX text, and PID held across the parallel calls, with the save-modification prompt appearing before and after. The two managed native operations on the actually distributed documents/xlsx 0.2.6 overlapped 47 samples, and the two private profiles overlapped 52 samples; the PDF is one page with complete Chinese, and the workbook cache is 18/#DIV0. The temporary profiles were fully cleaned, the real default profile's 71-file set/digests match before and after the tested calls, and both apps' strict signatures stayed valid. Evidence is saved in the task artifacts' `12/gui-coexist-native/`.
- GUI cleanup side effect kept separately: after exiting the acceptance GUI, taking AX again, the tool unexpectedly launched an empty StartCenter using the default profile. It only added `.lock` and 22 icon caches, with the original 71 files unchanged. After cross-checking PID, start time, and path, only that new instance was terminated; the added files were backed up, and after verifying SHA and device/inode, those 23 exact paths were deleted; only the 14 empty directories confirmed new this time were removed. Original files were never rewritten, the final file set/digests were restored, no soffice remained, and the app signature stayed valid. `recovery-before.json`, `recovery-result.json`, the parent agent's independent re-review, and the backups are all kept, never erasing the side effect as "never happened".
- First failures kept: the first round was cut by the WDIO outer 120-second budget; then Poppler's 10-second check failed in the driver startup context, with sampling in the dyld loading/library verification stage. The standalone-launch and post-connection release control passed, with no security attributes deleted and no checks relaxed; the causation of provenance and kernel time is still unproven. The empty instance of the owner across loaders was proven by run logs, and after explicitly binding the browser, real restart and full replay passed; the old bridge's WeakMap was unchanged.
- One cache audit wrongly treated the PDF/xlsx script's existing `sys.dont_write_bytecode=True` as the entry default; the pre-start False and the post-execution real value were recorded separately, and with a fresh default entry, 16 packages were imported and pip was run, strictly verifying the preinstalled area's file set/digests. The engineering check additionally caught a counting race where the response had ended but the source file was not yet closed; it switched to a single settlement on response finish/close, with regression on normal completion, early disconnect, and the active count returning to zero.
- The GUI's first UNO controller had the system LibreOffice's bundled Python SDK entry SIGKILLed (137), not a GUI or conversion failure; it switched to native UI forensics, without fixing the system Python or changing security settings. The first parallel operation succeeded, but the sampler wrongly used the old `macro:///` filter; after correcting to the current `vnd.sun.star.script:`, it re-verified with a new uncached workbook, keeping the original record.
- Not verified: other platforms and macOS 13/15 native first-run/security prompts; the Python-specific upgrade add-on area reset (this ticket chose a qpdf upgrade by agreement); production installer identity, legal, CDN, and the official catalog release. 01, 13, and 14 are not implemented.

### Implementation and final verification

- Implementation commit: `08a0b87330269c81cbab5cac3ca3ce5874a7b9d7` (`test(preinstall): verify real five-tool workflows`).
- Executed and passing: root `pnpm typecheck` (including the E2E type project), `pnpm lint` (172 existing warnings, 0 errors), `pnpm architecture:check --changed` (0 violations); affected engineering 23/23 across four files, covering real HTTP completion/interruption, owner identity and cross-loader instance binding, and the existing restart/bridge boundary. Candidate fixture validation, E2E type validation, current-change formatting, relative doc links, and diff checks pass. The old format check's Pandoc document failure was kept, then fixed, and the final format check passes.
- The CLI's own entries were executed: `pnpm --dir apps/spark-cli typecheck`, 33/33 successful and all Turbo cache hits (the log replaying an old worktree path does not mean this command ran in the old directory); `pnpm --dir apps/spark-cli lint`, 0 errors, 71 existing warnings, and 9 as-is upstream line-count admissions. The adapters' preinstall environment, LibreOffice/Python entry, and MCP network tests 19/19, and bootstrap's real MCP/Hook environment test 1/1.
- The final full candidate `desktop-e2e-20261029-192126-373` 1/1 PASS, 143.3 seconds; the earlier full attempt06 was also PASS, after which only the HTTP fixture ledger was fixed and the desktop artifact rebuilt from the final source for replay. The startup-restart boundary `desktop-e2e-20261029-185358-964` and the original default-start upgrade `desktop-e2e-20261029-190953-866` both PASS. All candidates remain pending. The actual old process tree exit, Host cleanup, and new PID have evidence; the original termination-signal receipt is kept and not written as App exit 0.
- Source package version 3.16.3, Electron 44.7.0; the default-App's `app.getVersion()` raw value was 44.7.0, now recorded in separate fields from the product source version. The run baseline HEAD, the then-uncommitted test source, and the App/CLI artifact SHAs are all kept, never presenting the WIP acceptance as corresponding only to the baseline commit.
- The five resources prepared in sequence, and the full original-session four-plugin and switch phases kept Agent PID 97105; after the App restarted in the upgrade phase, qpdf r1/r2's two real executions kept the new Agent PID 3590. The preinstalled Python's 23,003 entries (21,787 files/links) match strictly after the default-cache import and the real pip add-on install; the old qpdf was reclaimed by the later real App startup, and all five tools were deleted through the UI. The final Chinese PNG is byte-identical to the same-resource pages reviewed one by one.
- The open-source self-check found 0 competitor terms; the reminder kept 2 existing notices (the historical coverage matrix private-signing and the existing internal workflow command), neither added by this ticket. No push, MR, remote issue, or CDN release.
