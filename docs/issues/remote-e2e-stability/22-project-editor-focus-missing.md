# Focus stays on the page body after opening the editor from the project menu

Status: wontfix

## 2026-11-11: the UI-combination case switched to manual focus

This item no longer requires automatic focus after opening from the menu. R3A-UI-03 really clicks the name input after the editor shows,
then accepts the visible focus, layout, device info, offline entry, and reconnect. Candidate
`local-docker-20261111020847-58c88d` passed fully, with both language/theme/viewport groups reached.
This round did not fix the auto-focus behavior during menu exit; the original requirement of the standalone keyboard accessibility case is unchanged.

The current case is promoted: `conversation-session/remote/navigation/conversation-session-r3-ui-pairwise.test.ts`. Isolated replay `local-docker-20261111022019-db3cab` and default replay `local-docker-20261111022129-c207f4` both pass. The menu auto-focus requirement is canceled, so this ticket implements no product change; the standalone keyboard contract is unchanged.

## History: 2026-11-10 single-window confirmation that focus was grabbed by the exiting menu

`local-docker-20261110112855-01362a` reproduced again. After stopping other GUI tests,
the `ui-pairwise.json` of `local-docker-20261110114234-e7c551` records the actual `focus()` call stacks and
`focusin` / `focusout` events; the original assertion waiting for editor focus was not modified and still fails after 5 seconds.

The event order is confirmed:

1. Clicking Edit project in the project menu, React autofocuses the `project-name` input and it receives `focusin`.
2. The still-exiting Radix Menu receives `onItemLeave` and calls `contentRef.current.focus()`;
   the source map locates it at `@radix-ui/react-menu/dist/index.mjs:242`.
3. The input receives `focusout` and the menu content receives `focusin` again; the menu then unmounts and focus lands on `BODY`.

```mermaid
sequenceDiagram
  participant E as project editor
  participant M as exiting menu
  participant B as page body
  E->>E: input autofocus / focusin
  M->>M: onItemLeave focuses menu content
  E->>M: focus leaves the input
  M->>B: menu unmounts, focus lost
```

This round ruled out parallel-window interference and also ruled out "the input never autofocused". The fix suggestion at the time was to prevent a closing menu from
retaking focus after the editor opens; that batch did not force focus or extend waits in the test, and did not modify the product.
The candidate stayed pending then, and the temporary collection code was removed; this state and the auto-focus requirement have been superseded by the decision at the top. This root cause is recorded separately from "wrong layer registration order after a project settings round trip".

Business baseline `d31e735905cf744e75a0a93548a80acabe871ae5`, test patch 08.
The `uipairwise` of batch `r3-server-20261011143037600-31012b` failed at 132.2 seconds.

## Historical run evidence

In the English, dark, 960x700 scenario, clicking Edit project through the real project menu showed the editor and the correct directory.
The test waited 5 seconds, requiring activeElement inside the visible editor; the final result was `focusFailure={tag: "BODY", testId: null}`.
The last video frame shows the editor input without a focus ring. This run did not manually focus the input, and did not fail immediately on reading the first mounted frame.

```text
project menu → Edit project → editor shows
  → wait for visible focus into the editor (5 seconds)
  → activeElement is still BODY
```

The `ProjectEditor` name input declares autoFocus, and the project menu opens the editor via `onSelect`.
The ordering between focus return on menu exit and Dialog focus management needs checking; the current evidence does not yet uniquely point to one callback.
That historical batch did not modify the business implementation and did not force focus in the test. The follow-up Chinese/light, offline, and reconnect matrix was not reached.

This item corresponds to the focus-usability requirement of [R3A-UI-03](../../testing/r3-remote-automation-case-matrix.md).
Evidence lives in the `ui-pairwise.json`, failure video, and logs of the above batch's `uipairwise`.

## History: 2026-10-20 staging re-verification

Baseline `52cd1bc1d3`, batch `r3-server-pending-52cd-b-pending-uipairwise` reproduced again.
First fix the old E2E's native-device `title` assertion, checking the visible device name and real hover details per RDUX-12;
the full device name, remote path, and no-op button all pass, and the project menu shows normally.
Then clicking Edit project still fails the 5-second focus assertion, with `ui-pairwise.json`
recording `focusFailure={tag:"BODY",testId:null}`. No forced focus or added delay,
and the Chinese light-theme and offline reconnect steps were still not reached.
