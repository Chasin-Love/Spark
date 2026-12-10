# 03 — Remote Connection Presentation Model, 5 States and Terminology

Status: done

**Parent spec:** [Remote Connection Interaction and Visual Experience Optimization](./01-remote-connection-ux-optimization.md)

**Blocked by:** [02 — Connection Log and Error Contract](./02-connection-log-and-error-contract.md). This ticket's error classification must cover every error code settled by 02.

**Behavior to deliver:**

- **Consistency everywhere**: the same device shows exactly the same state color, copy and primary action in the sidebar, conversation header, detail card, settings page, wizard and task row.
- **Only 5 states**: the user only needs to know these 5 states: Connected, Connecting, Not Connected, Needs Attention, Connection Failed.
- **Explicit disconnect is not a failure**: when the user disconnects explicitly, show a neutral-color "Not Connected".
- **Needs Attention has a next step**: all of the following show as "Needs Attention" with the corresponding action: needs update, needs install, needs new-device confirmation, needs a password refill.
- **Outdated local client points to Desktop**: when the local Desktop version is too old, guide the user to update Desktop.
- **No more engineering jargon**: no engineering jargon appears in the UI.

Corresponds to the parent spec's "Remote Connection Presentation Model", "Connection Error Classification", "Terminology and Copy" and "Design System" sections.

Scope:

- **Presentation model**: create a new UI-layer pure-function module with two entries: state mapping and error classification. Inputs, outputs and decision rules follow the parent spec.
  - Use it to replace the existing three sets of state mappings and the existing error-copy mapping.
  - Migrate all consuming interfaces onto the presentation model, but keep the current layout without re-laying out. Layout rework is owned by 10 through 13.
- **Design system**: add an "in-progress" semantic color. "Connecting" no longer borrows the SSH type color or amber.
- **Defect fixes**:
  - Two spinners appear while connecting.
  - "Auto-recover n/3" must be visible in the UI, not only in an aria-label.
  - When the local client is too old, the primary action should be "Update Desktop"; the "Connect" button must not be hidden by mistake.
  - Devices needing install or update no longer show as "Offline".
- **Terminology**:
  - Clean up all remote-related Chinese and English copy per the parent spec's glossary.
  - Rename the settings section to "Remote Devices".
  - Rewrite the copy about "generation change", "official history" and migration reports into wording users can understand.
- **Cross-module spec tidying**:
  - Write the state-mapping table, glossary, error-classification table and acceptance scenarios into the [Remote Device Connection UX Spec](../../architecture/remote-device-connection-ux-spec.md).
  - Annotate superseded old spec sections.
  - Update the index of the [Remote Main-Chain Reading Entry](../../remote/README.md).
  - Update [DESIGN.md](../../../DESIGN.md) and the [token conventions](../../../DESIGN.md).
  - Register the follow-up topics from the parent spec's "out of scope" in [R3 open issues](../../architecture/r3-source-server-remote-open-issues.md).

Acceptance criteria:

- [x] **State-mapping tests**: table-driven tests cover every input combination listed in the parent spec, asserting the visible state, short text, semantic color, icon and primary action.
- [x] **Error-classification tests** cover:
  - every error code from 02, plus the fallback for unknown cases;
  - the copy variants per connection method;
  - "Download on the Remote Instead" only appears for SSH with local download selected.
- [x] **All interfaces read only the presentation model**: the sidebar, conversation header, detail card, settings card, wizard, task row and settings-nav status dot all read state only from the presentation model; the old mappings are fully deleted. Every interface has a component test asserting it renders the model's output.
- [x] **Explicit disconnect**: after an explicit disconnect, both the sidebar and the settings page show a neutral-color "Not Connected". Covered by E2E.
- [x] **Needs update**:
  - Shows "Needs Attention · Needs Update".
  - When the local Desktop is too old, the primary action is "Update Desktop".
  - Write the reproduction test before fixing.
- [x] **Silent reconnect at startup**: each project row has only one spinner; auto-recovery progress is visible in the UI.
- [x] **Design token**: the "in-progress" semantic color is written into the design spec and token docs. Extend the remote UI's token-compliance test and make it pass.
- [x] **Banned-word scan**: add a test that scans the remote-related Chinese and English language packs, confirming none of the banned words listed in the parent spec appears. All new and rewritten copy exists in both Chinese and English.
- [x] **Spec and case sync**: cross-module spec tidying complete, all links usable; sync the case catalog per the [E2E workflow](../../../.agents/skills/e2e-case-lifecycle/SKILL.md).
- [x] **Mandatory checks**: commit locally only after `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, the affected unit tests and the affected E2E all pass.

## Verification Record (2026-09-27)

- The five states and error classification were unified into the UI pure-function presentation module; the device's original text and project display errors are separate inputs, and repair actions relate to the connection that actually produced the state. The sidebar, conversation header, detail card, settings card, wizard, task tag and settings nav all read the model.
- The dual-axis standard/spec review passed re-review. The review's operation dispatch, error connection selection, project recovery facts and localized error coverage issues all have regression.
- `pnpm typecheck`, `pnpm lint` (pre-existing warnings only), `pnpm architecture:check --changed` and Desktop E2E typecheck pass. The final affected regression passed 755 items across 95 files, including the existing phone replayable/isolated/recovery unit tests; there was no real-phone verification.
- All three real SSH cases pass: RDUX-STATE explicit disconnect, neutral color; SSH-P0-CONN-01/02 retry after wrong password and first install/directory selection; RDUX-LOG connection refusal and log filtering. Artifact: `packages/desktop/.e2e-artifacts/rdux03-verified-final`. Chinese/English, light/dark, 1400/900px desktop screenshots checked; new cases stay pending, not auto-promoted manually.
- Synced the case catalog, coverage matrix and remote server execution queue; the new fixture check passes. Fixed the race where the existing SSH test's initialization judged the onboarding screen before the first screen, and the telemetry test's stale assertions after 02's error-code expansion.
- **Full-scope limits**: the full unit-test run required by implement was executed, 18,586 items passing; this ticket's stale assertions and post-review changes at the time were all verified by the final affected regression. The remaining baseline failures are the two `ReferenceError: mode is not defined` at `packages/services/test/repoSnapshotUploadTransport.test.ts:133`, which still fail when rerun alone; both that file and its HEAD blob are `8738440a41e8e19f98a31918a54b7cc61ee8ce6b`, and this ticket did not modify services. The upload memory-threshold failure seen in the full run passes when rerun alone.
- After being informed of the two baseline failures above, the user explicitly authorized recording the exception and committing this ticket's changes locally; the baseline failures are not part of this ticket's fix.
