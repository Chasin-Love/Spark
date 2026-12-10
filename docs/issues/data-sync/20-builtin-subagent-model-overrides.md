# 20: Push built-in subagent model overrides

Status: done

**Parent:** [Data sync: push local config to a remote device](../../remote/data-sync.md)

**What to build:** after the user picks a model for the built-in `general-purpose` / `Explore` on the local settings page, the remote device still uses its own `agents-state.json`, and the local choice has no entry to push over. In the data sync dialog's "subagents" category, list the built-in agents that have overrides as items, in the same list as user subagents, reusing the existing row states, checkboxes and push flow.

**Blocked by:** [09: subagent category and new sync channel](09-subagent-category-sync-channel.md)

## Decisions (2026-11-02, confirmed with the user)

1. Built-in agents only. Plugin agent model overrides are not synced.
2. Do not validate whether the remote has the corresponding Provider, model and reasoning tier, same as the `model` in user subagent frontmatter.
3. When local inherits the default, the row is not listed, and the remote override is not cleared either (push never deletes remote-only entries).
4. The two writers of the remote `agents-state.json` (the settings page subagent service, sync import) are not unified this time; recorded as a known limitation.
5. No grouping; built-in rows are mixed with user subagents. A "differs" row shows the remote's current model.

## Acceptance criteria

- [x] Local has an override, remote does not: the row action is "push", checked by default; the description line is "built-in · model … · reasoning tier …".
- [x] The two sides' overrides differ: the row action is "differs · different content", unchecked by default; "remote: …" shows under the description.
- [x] Both sides' overrides match: "synced", not checkable. Local inherits default: not listed.
- [x] Push only changes the selected items in the remote `builtInModelSelectionOverrides`; `disabledAgentIds`, plugin overrides and unknown fields are preserved as-is.
- [x] After clearing the local override and reloading: the row disappears and the remote override stays unchanged.
- [x] If the remote override is modified after the list loads: push returns `conflict` and writes nothing.
- [x] Chinese, English, Japanese, Korean and Russian copy all complete.

## Verification

- E2E: DSYNC-09-03 / 09-04 (`conversation-session-remote-data-sync-subagent-push.test.ts`) cover row states, conflicts, corrupted state files and field preservation; DSYNC-09-05 (`conversation-session-remote-data-sync-builtin-subagent-runtime.test.ts`) covers an existing remote task's next Explore turn using the pushed model after the push. Local Docker remote runner.

## Comments

- 2026-11-02 verification: macOS (Apple Silicon) local Docker remote runner (linux/arm64 container, remote package rebuilt) DSYNC-09-01/02/03 passed, artifact `packages/desktop/.e2e-artifacts/local-docker-20261102081334-c79be1`.
- 2026-11-02 full verification: DSYNC-09-01~05 passed; switching the source back to `8ac9fccc501` makes 09-03/04/05 fail. Regression: p0 and the 12 data sync remote specs passed; scope-by-device (DSYNC-15) on HEAD failed the first 2 of 12 runs at 15-01 "open the remote subagent edit form" and passed the next 10, baseline passed 3 runs, no failure sample with diagnostic logs was captured, attribution undecided; r3-subagent R3A-TASK-06 fails on both HEAD and baseline ("no details entry for the atomic session after cold start"), unrelated to this ticket. Light / dark, Chinese / English screenshot checks passed.
- Observation (unhandled): the existing `migrateSubagentStateFile` rewrites the whole state file (content unchanged) when the `builtInModelSelectionOverrides` key order differs from Explore and general-purpose.
