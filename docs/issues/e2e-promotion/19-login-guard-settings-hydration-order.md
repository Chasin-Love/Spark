# Cold-resume welcome page and settings hydration order

Status: needs-triage

2026-10-19. Diagnostics only; the business implementation is not modified. The Hook's ordering gap is reproduced; it is not yet proven that the formal E2E failures were triggered by that gap.

- Formal case: `conversation-session-thought-level-cold-resume.test.ts` (I63). The isolated replay passed; the default replay `pending-promotion-formal-default-32-20261019` stopped at the API Key welcome page after the preparation-stage renderer reload, never executing the first model request under test.
- Runtime: after a full Electron restart it did enter the workspace; the helper restoring model preferences then ran a renderer reload, and the second startup stopped at the welcome page. The Provider count matched the successful isolated round, but the count itself cannot prove domain settings and model availability.
- Standalone diagnostic: feed `useProviderAvailabilityLoginEntryGuard` an available model list with `providerFamilyDomain` not yet loaded, then update the domain to a valid value. The first check opened the welcome page; later domain hydration never closed it. The assertion expecting a final `setLoginEntryOpen(false)` call failed, with the actual value still `true`.
- Static correlation: `Root.tsx` sets `providerFamilyDomainMigrationComplete` first, then awaits `refreshAppSettings()`; the guard only performs one startup check. The actual arrival order of these two facts in the failed rounds must be proven; the Hook diagnostic alone cannot establish an Electron root cause.
- Evidence directory: `packages/desktop/.e2e-artifacts/pending-promotion-20261016-02001f1247/`, containing `login-guard-hydration-diagnostic.test.ts`, the corresponding logs, and the diagnostic scope note. The diagnostic test is kept in the artifact and not added to the business test suite.

```mermaid
sequenceDiagram
    participant V as 模型列表
    participant S as 应用设置
    participant G as 启动守卫
    V->>G: 可用 Provider 已水合
    Note over G: 域设置仍未水合
    G->>G: 打开欢迎页并标记检查完成
    S->>G: 有效域设置到达
    Note over G: 独立 Hook 诊断中未重新检查
```

I63 now appends sanitized config readings at failure: domain, Provider switches, whether an API Key exists, and model disable reasons. The rerun distinguishes config loss from startup judgment order; a single passing rerun does not mean the old failure is explained or fixed.

Addition: all settings writes before the failed round's restart kept `providerFamilyDomain=zai` and `providerFamilyDomainMigrated=true`; from then to the failure there are only read logs, no new settings writes. The successful isolated round used the same domain. The sanitized extraction is in the same directory's `login-guard-persisted-domain-evidence.json`. This supports continuing to check renderer hydration order, but still cannot prove what value the guard saw on its first call.

Second independent scene: `conversation-session-purpose-section-drag.test.ts`'s formal isolated replay
`pending-promotion-formal-isolated-83-20261019`. Entering the workspace, the preparation-stage refresh, drag sorting, and collapse assertions all succeeded;
after the first case refreshed again to verify persistence, the recording shows the API Key welcome page, and the following three cases also failed for not being in the workspace.
The last three settings writes before the refresh all kept `providerFamilyDomain=zai` and `providerFamilyDomainMigrated=true`,
with no settings writes afterward. This case sends no model request, so a missing model response cannot explain this scene.
Both cases now append sanitized config readings at failure; the renderer's hydration order at the first guard call still needs confirmation, and the issue cannot be closed on a passing rerun.

Third independent scene: PV4-25U `conversation-session-command-unknown-recovery.test.ts`.
The isolated round passed; the default round `pending-promotion-formal-default-190-20261019` stopped at the welcome page after the renderer reload,
and the failure recording's last frame shows the account connection and API Key entries; the pane's sessionId is null. Sanitized config readings at failure were added.
This test originally matched the answer marker in the prompt against the whole timeline; it now waits for the assistant body before refreshing;
that is a pre-barrier correction and cannot be taken as proof the welcome page issue is fixed.

Fourth independent scene: AUTH-08 `web-remote-control-auth-gate.test.ts`'s isolated round
`pending-promotion-formal-isolated-236-20261019`. Chinese light/dark and English light all completed the auth gate assertions with screenshots;
after switching to English dark and refreshing, the failure recording shows the welcome page, the workspace is unreachable, and the remote-control gate for that combination is unverified.
That round had no model request, so it cannot be attributed to a missing model response; it stays recorded as a startup recovery anomaly and is not closed by repeated refreshes or a later passing rerun.

## staging 52cd1bc1d3 continuation

I63, CWP02, PV4-25U, and AUTH-08 passed 8 items this round, with no welcome page reappearing.
The replay IDs are `pending-resume-52cd-b-32-pending-20261019`,
`pending-resume-52cd-b-83-pending-20261019`、`pending-resume-52cd-b-190-pending-20261019`、
`pending-resume-52cd-b-236-pending-20261019`. The last three passing runs saved the actual guard inputs via read-only CDP logpoints,
and every observed check showed the domain hydrated, Provider available, and `shouldOpenLoginEntry=false`; I63's cold start did not hit the refresh logpoint.
The old failures remain unexplained and the related files stay pending. The diagnostic config's first attempt never started the case because of a TypeScript loading entry error;
that attempt was diagnostic infrastructure failure, counting as neither product reproduction nor passing evidence.

## 2026-10-20 continuation evidence (staging 52cd1bc1d3)

Directory selection NDP01/NDP02/PRO01's `pending-resume-52cd-g-265-isolated-20261019` also stayed on the welcome page after refresh. The standalone diagnostic `extra-b-265` had normal guard inputs, and the page had restored the new project's primary directory; that round also false-alarmed because the E2E still waited for the old default directory, now changed to wait for the actual primary directory. `t-265`'s later failure happened before trust confirmation (the dialog still up), never reaching the refresh step; it can neither close nor reproduce the welcome page issue.

Directory selection's separate layout defect was fixed: `u-265` read-only sampling saw the button move from x=1037 to about x=727 after window restore, with the max-width/max-height transition still active at click time; `v-265`'s "transition finished before click" regression assertion failed. After waiting for the actual viewport and dialog transition to finish, `w-265` passed the full path 1/1. That test fix did not touch the login guard; the file stays pending, and the old welcome page scene still awaits explanation.
