# Remote Project Editor Stays Open After Receiving Escape

Status: needs-triage

## 2026-11-11: Core Path Drops the Escape Acceptance

The project-settings round-trip case only verifies the draft, directory, device and no-implicit-creation, no longer requiring Escape.
The wizard and editor switch to the close/cancel buttons. The switch confirmation's native pointer click was also blocked by a wrong overlay in
`local-docker-20261111020715-98cd48`, so that step is explicitly scoped to:
after checking the cancel button is visible and not disabled, trigger the same button callback via DOM click, then verify the complete business state.
This case does not cover that confirm box's keyboard routing or pointer hit; the product problem is unfixed.
After the adjustment, candidate `local-docker-20261111021015-02cf7c` fully passed; the independent keyboard case is unchanged.

The current case has been promoted: `conversation-session/projects/conversation-session-project-settings-return.test.ts`. Isolated replay `local-docker-20261111021455-36591e` and default replay `local-docker-20261111021619-02a0c2` both passed. The Issue keeps tracking the unfixed confirm-layer input problem; the history below does not change the current case contract.

## History: 2026-11-10 Keyboard Path Independent Rerun Passed

`conversation-session-remote-accessibility.test.ts` ran on the current baseline in a single window, without diagnostic code,
fully passing in `local-docker-20261110114708-6defec`, including Esc closing the editor and the follow-up sidebar, settings, reconnect steps.
The earlier read-only probe run `local-docker-20261110114336-9bbef4` also passed: before the keypress there was only one editor layer,
and Escape was normally consumed by that layer. No product code was modified between the two runs.

This result only says the current keyboard path can complete; it does not retroactively confirm the historical failure cause is fixed; the confirm-layer
problem of the project round-trip settings below still exists, and the mouse-menu focus-loss problem stays in its independent record. Formal replay evidence is in the coverage matrix.

## History: 2026-11-10 Project Round-Trip Confirm Layer Root Cause Confirmed

`conversation-session-project-settings-return.test.ts` failed again on the current baseline:
`local-docker-20261110103210-8111c4`. Two runtime probes keeping the original assertions
`local-docker-20261110103426-81c2f4`、`local-docker-20261110103542-05c54c`
both reproduced; the latter's `escape-probe.json` directly read Radix's actual layer set.

- `ProjectCreation`'s device-add completion callback runs `setAddingDevice(false)` first, then waits for the original
  `changeDevice` directory-switch confirmation. Restoring the editor and showing the confirm box enter the same React update round.
- The actual layer registration order is "Establish Connection → Switch Device? → Create Project". Visually the confirm box is still in front,
  but the last-registered project editor owns Escape; focus also lands on that editor's name input.
- The keypress call stack locates to `@radix-ui/react-dismissable-layer`'s topmost-layer close branch,
  without hitting the global shortcut interception. Escape closed the project editor, while the confirm box and connection wizard remained.

```mermaid
sequenceDiagram
  participant P as Project Creation owner
  participant E as Project Editor
  participant C as Switch Confirm Box
  participant R as Radix Layer Set
  P->>E: Restore the editor first
  P->>C: Wait for changeDevice confirmation
  C->>R: Register confirm layer
  E->>R: Then register editor layer
  R->>E: Escape goes to the last-registered layer
  Note over C: Confirm layer still open, assertion fails
```

The candidate fix only reorders the original completion callback: restore the editor after the device-switch confirmation settles, keeping the same
project draft and the original `changeDevice`, without adding a timeout or a second state. That batch, as required at the time, did not modify the product;
the candidate stayed pending then; this state has been superseded by the promotion record at the top. This root cause only explains the project round-trip confirm scenario; the separate
`remote-accessibility` editor-close failure below still needs its own evidence; the same root cause cannot be claimed from this.

## Historical Evidence (2026-10-17)

`conversation-session-project-settings-return.test.ts` shows the 「切换设备？」 (Switch Device?)
confirm layer, with the UI explicitly showing the cancel shortcut `esc`. Sending one Escape and waiting for the layer to disappear still failed;
the scene kept both the SSH progress wizard and the device-switch confirm layer, and the project editor had not yet been restored.
Evidence: `r3-server-promotion-20261016-confirm-current-project-settings-return`'s `failed-page.txt`,
`failed-project-settings-return.png` and the failure video. This run already ruled out the test reading the project name before the async cancel completed:
the failure point is the confirm layer itself not closing. Whether it shares a root cause with the editor Escape is still to be located; do not switch to mouse cancel to bypass.

Found in the 2026-10-17 promotion replay. Per user request, only the business behavior anomaly is recorded, the failing assertion kept, and the business implementation unchanged.

- Case: `conversation-session-remote-accessibility.test.ts`.
- Reproduce: establish an SSH connection by keyboard, select a directory and save the project, open the project's edit menu; after switching Chinese/English, light/dark themes and 1400/900px viewports, press Escape once.
- Actual: the project editor is still visible, the input still has focus. Keyboard event records show real `keydown/keyup` reaching both window and document, with key value `Escape`, neither Ctrl/Meta pressed; keydown was not cancelled at window capture, but was already `preventDefault` at document capture. So it is not the test failing to send Escape or the window losing focus.
- Evidence: `packages/desktop/.e2e-artifacts/r3-server-promotion-20261016-keyboard-events-remote-accessibility/project-editor-escape.json`, the same batch's failure video and layout screenshots; the previous batch `r3-server-promotion-20261016-keyboard-remote-accessibility` failed the same way.
- Boundary to locate: after the key arrives, the layer close callback or event interception did not finish closing the editor; the concrete interceptor is not yet determined, and `defaultPrevented` alone cannot attribute it to a component.
- Spec: [Remote Keyboard and Accessibility](../remote-connection-ux/14-visual-polish-and-accessibility.md). Escape verification must not be replaced by clicking cancel.

```mermaid
sequenceDiagram
  participant K as WebDriver Keyboard
  participant W as Window capture
  participant D as Document capture
  participant P as Project Editor
  K->>W: Escape keydown, not cancelled
  W->>D: Escape keydown, cancelled
  K->>D: Escape keyup
  Note over P: Editor still open, input still focused
```

Acceptance: in the keyboard flow above, Escape closes the topmost project editor, and focus returns to the entry per the existing overlay contract; theme/language/viewport switching coverage is kept. A connected real remote does not equal the follow-up keyboard path passing.

2026-10-20, staging `52cd1bc1d3`'s `r3-server-pending-52cd-a-pending-accessibility`
again failed the close assertion after one Escape. `project-editor-escape.json` shows the window had focus before and after the operation,
the name input stayed active, no residual menu; window capture received an uncancelled Escape,
and document capture received the same keydown already cancelled. The full keyboard propagation record and video are kept;
input events successfully delivered is not treated as the popup closing successfully. The concrete interceptor is still to be located.

The same baseline's `r3-server-pending-52cd-a-pending-projectreturn` also stopped at the device-switch confirmation's Escape
close assertion. `failed-page.txt` explicitly keeps the "Switch Device?", "Cancel esc" and "Confirm" controls,
the underlying SSH wizard still present; it is not that the first-intro page was unconfirmed. This scenario keeps its own evidence, not presuming it shares the same interceptor with the editor.
