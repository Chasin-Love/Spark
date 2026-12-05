# Git File-Change Find Only Expands the File, Never Locates the Hit Text

Status: needs-triage

Reproduced in the 2026-10-17 promotion replay. Per the user's request, the business anomaly is recorded, the E2E failure assertion is kept, and business implementation is not changed.

- Case: `packages/desktop/test/e2e/conversation-session/presentation/manual-review/pending/conversation-session-chat-find-refocus.test.ts`.
- Setup: a real Git repo has 1300 changed lines, line 80 holds a unique marker; the long conversation body is really returned by the case-local Provider.
- Repro: open task find, complete the first locate in conversation scope plus the previous/next/Enter/Shift+Enter regression, then switch to file-change scope and search the unique marker.
- Actual: result count `1/1`, the file is expanded; the Git scroll container has `scrollTop=0`, height `686px`, the hit text is `1239px` from viewport center, and it is still not located within 20 seconds. All four repeat navigations in conversation scope passed.
- Implementation evidence: `packages/ui/src/GitPane.tsx` expands the file after computing the global hit and locates the file row via the virtual list's `scrollToIndex`; it currently does not pass the hit line position to the diff display layer, nor scroll to the real text hit. Locating the file item cannot replace locating the text inside the file.
- Run evidence: `test-results.ndjson`, the failure recording and desktop logs of `pending-promotion-repair-proof-current-1-1-20261016-02001f1247`.
- Spec: [find result navigation semantics](../../ui/chat-find-placement.md) requires re-centering the hit in both scopes. The assertion cannot be weakened to verify only count or expansion.

```mermaid
flowchart LR
  A[Enter unique query term] --> B[Result count 1/1]
  B --> C[Expand target file]
  C --> D[Virtual list locates file item]
  D --> E[Hit text inside file still outside viewport]
```

Acceptance: the first search and repeat navigation after scrolling away both center the hit text; both conversation and file scopes and all four navigation entries pass. The exact fix still needs to be determined together with the renderer's text highlight and virtual scroll ownership.

## 2026-10-20 Continuation Evidence (staging 52cd1bc1d3)

`pending-resume-52cd-extra-a-904-pending-20261019` again recorded a file-scope search `1/1` with expanded=true, the hit 1239px from viewport center, scrollTop=0, viewportHeight=686px; in-file hit locating is still not done.
