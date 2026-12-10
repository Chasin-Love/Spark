# Help Config Verification and E2E Coverage

> Todo103: this doc keeps the established behavior and historical acceptance records of staging; historical pass counts are not counted as passes of this round.
> The integration evidence of this round is recorded separately in todo103-staging-integration-ledger.md, and the Provider/Selection boundary is unchanged.

## Feature Summary

Todo103 re-verification fix: `setApplicationLocale` is the Main native menu state, not the same as the Renderer
language setting. The current formal case first writes English into the isolated config and reloads, then runs the English UI assertions; on finish it restores
the original setting. Otherwise, on a Chinese system the existing Help/feedback entries would be misjudged as missing. No change to the product language mechanism is needed.

| Item | Decision |
| ----------- | ------------------------------------------------------------------- |
| Purpose / mode | Verify client/configs migration, implementation-handoff |
| Layer | option-source, validation, commit-effect, persistence |
| Established semantics | Follow settings-community-link-config.md and the migration rules confirmed by the user for this task |
| Out of scope | Ticket submission, Agent/session, owner, continuous/replayable, server changes |

## UI Surface Matrix

| Scenario / entry | Shared implementation / owner | Default and validation | Commit target | Mode difference / isolation |
| ------------------------------------ | ------------------------------------------------------ | ----------------------------------- | -------------------------- | ------------------------------------ |
| Question-mark menu community | WorkspaceHelpMenuButton → platform → desktopHelpConfig | Current language remote→built-in | shell.openExternal | Desktop / Web platforms open separately; session unchanged |
| Native menu / command palette feedback | desktopCommandHandlers → helpAppConfig | false→built-in dialog; true→remote or built-in address | OpenFeedbackDialog / shell | Web platform always opens the address |
| Windows caption / command candidate community visibility | canOpenCommunity | Same language with no remote and default value then false | Read only | Display state is not taken as an opened link |
| Question-mark menu issue report | helpMenuActions / feedbackStore | Does not read the feedback switch | Built-in Dialog | Independent of the platform feedback mode |
| Browser config read | resolveWebHelpConfig / readHelpConfig | envelope, same-language default | fetch + in-memory Map | Web omits platform; no new remote-control Host |

## Shared And Divergent Behavior / State Owners

HTTP and in-memory cache rules share helpAppConfig; the feedback UI entry does not share the switch.
The remote API is the config authority, the built-in JSON is the default value, the Map only stores successful responses for 1 hour; there is no persistent write.

```text
Config state → user entry / platform action → current endpoint request → code=0 validation
                                      |
                     in-memory success cache ←---+---→ per-field / same-language fallback
                                      |
                       external link call / built-in dialog / unavailable
```

## Feature Relationships / Must-Preserve Invariants

- must-inspect: reader → Desktop/Web, neither may request the old CDN, cache failures, or pollute across endpoints.
- should-inspect: menu language, actual external link, built-in dialog appears; "external link call count temporarily zero" must not pose as dialog success.
- invariant-only: task, remote attachment, continuous/replayable are not in this request chain.
- evidence-only: the original HC-01 uses a net.fetch mock, which proves only the request options, not real HTTP transport or disk cache behavior.

## Codegraph Evidence / Graph Drift / Graph Delta

The current tool provides no codegraph index query; direct calls were checked with rg by definite file seeds, depth 2.
seeds：helpAppConfig、desktopHelpConfig、desktopCommandHandlers、communityUrl、WorkspaceHelpMenuButton。
The graph has no help config capability yet, so this round adds a confirmed capability seed and does not infer other business dependencies.
Drift candidate: the question-mark menu currently always shows the community item, and only the Windows caption and command palette have a visibility gate;
the tests explicitly distinguish platform availability from the question-mark menu, avoiding a claim that all entry hiding was verified.

## Clarification / Boundary Decisions / Dimensions

The user confirmed the migration rules and authorized completing verification; the established semantics are not asked again.
The dimensions are zh-CN/en-US, remote full/partial/failed, same/different endpoint, first/repeated request, Desktop/Web.
Workspace identity, model and theme do not affect the pure config result, so the full Cartesian product is pruned; desktop verifies representative paths by real entry clicks.
Exact TTL expiry and switching endpoint while a request is incomplete stay in controllable-clock unit tests, and an E2E wait of 1 hour is not used as verification.
This round runs local verification only; the browser narrow-screen config integration is not a full phone remote control acceptance.

## Accepted Cases / Coverage Matrix

| ID    | Setup                                                        | Action                                           | Must assert                                                         | Evidence layer               |
| ----- | ------------------------------------------------------------ | ------------------------------------------------ | ---------------------------------------------------------------- | -------------------- |
| HC-01 | Local HTTP fixture with full Chinese and English config | Click community in the real question-mark menu; call Chinese/English availability and click again | Correct-language external link, actual request path/params/count, repeated reads hit memory | UI + network |
| HC-02 | Remote has only Chinese, fixture provides English built-in default | English platform community action | Uses the English default; never enters the Chinese remote | runtime + filesystem |
| HC-03 | Remote false, local true; another endpoint remote true | Platform feedback action | false shows the real built-in Dialog, the external link is not called; true opens the remote address | UI + runtime |
| HC-04 | 503 / business error / invalid JSON | Platform availability and community; recover with a successful response from the same endpoint | Default available, failures not cached, new address after recovery; platform unavailable with no value | HTTP + runtime |
| HC-05 | Chromium narrow screen loads the actual Web resolver bundle, HTTP fixture is mutable | zh/en, concurrent, reload the browser page | Same-language result, no platform, requests merged; reload re-requests instead of using the HTTP cache | browser + HTTP |

## E2E Handoff Notes

- The user explicitly authorized promotion after 8/8 passed locally; the formal path is `packages/desktop/test/e2e/feedback/help/help-client-config.test.ts`, collected by the default desktop E2E.
- The fixture uses case-local JSON; the model request policy is none, all help requests are synthetic, with syntheticReason noted.
- The local HTTP server listens only on loopback; each case has an independent origin, and settings and the temporary default config file are restored.
- The existing e2e:fixture:check / e2e:promote implement only the conversation/plugins domains and cannot handle settings directly.
  This case uses the local fixture contract check and WDIO; it is not moved into conversation to bypass the domain limit.
- Docker verification was stopped at the user's request and only the local result is used; Windows/Linux real devices and phone real devices are not verified.

## Unresolved Questions / Planning Handoff

No new product semantics are pending; the display issue of the question-mark menu with no config is recorded as existing drift, and the UI is not changed in this pure migration verification.
This file also serves as impact brief, catalog, matrix and pruning record; the actual run evidence is below.

## Verification Record (2026-09-04)

- macOS first round 8/8 passed: `desktop-e2e-20260904061809303-p54917-66703063e8ddebb5`, including real HTTP and a 390×844 Chromium browser window.
- The formal API was requested separately for darwin-arm64, win32-x64, linux-x64 and Web omitting platform, all HTTP 200 / code 0, all containing the three help fields. This evidence is not Windows/Linux UI real-device verification.
- The original settings/manual-review path was not covered by the default WDIO exclude, and has now been moved to the existing auth/config `manual-review/pending`, so candidate cases do not accidentally enter the default suite.
- `e2e:fixture:check` explicitly returns unsupported domain for the new path; the tool rules are not changed and no provider fixture is forged. Self-check confirms that the 8 synthetic scenarios of the manifest all have reasons, all files exist, the canonical spec is `./test/e2e/feedback/help/help-client-config.test.ts`, and the provider policy is none.

- After moving to the supported candidate directory, re-run with the limited common provider fixture 8/8 passed:
  `desktop-e2e-20260904062010268-p58126-9129778db7899df8`. The provider capture records are 0.
- Help config related unit tests 36/36 passed (shared reader, remote config, Web resolver, desktop commands).
- `pnpm --filter @spark/desktop typecheck:e2e`, `pnpm typecheck`, `pnpm lint` all pass;
  lint 41 existing warnings, 0 error.

### Re-run the Formal Case

```bash
E2E_PROVIDER_REPLAY_FIXTURE_PATH=packages/desktop/test/e2e/fixtures/upstream/common.json \
pnpm --filter @spark/desktop test:e2e -- --spec ./test/e2e/feedback/help/help-client-config.test.ts
```

Finish typecheck before building/running Electron, so the two do not write out/host at the same time.
Docker is not used at the user's request; this round's container attempt was terminated and is not counted as a pass.

### Promotion Record

On 2026-09-04 the user explicitly asked to promote after passing. The promotion dry run rejected the auth/config path,
because the script supports only conversation-session; following the existing practice of this domain it was moved directly to the root formal path,
the helper import was fixed, and the existing canonical manifest and case-local fixture were kept.
No conversation provider fixture is added and it is not added to the Docker preset.

Local verification after promotion:

- Formal path default replay: 8/8 passed, artifact `desktop-e2e-20260904063506750-p72944-12b19ddcc35e5a3d`.
- Formal path common fixture replay only: 8/8 passed, artifact `desktop-e2e-20260904063636183-p75423-66532649b7413591`.
- `SPARK_E2E_MANUAL_REVIEW` was not set in either round, and the formal spec was run normally by desktop WDIO.
- `typecheck:e2e`, `pnpm typecheck`, `pnpm lint` pass (41 existing warnings, 0 error); format and diff checks pass.
- Manifest validation confirms the formal path exists, the 8 synthetic scenarios all note reasons, the file fixture exists, and the provider policy is none.

## Optional Login Header Increment Acceptance (2026-11-03)

HC-05 reads anonymous, account A, account B and logout state in turn in the same Chromium page, asserting request headers, same-identity de-duplication and cache isolation. It corresponds to the optional login convention of client-config-service.md; this formal E2E 9/9 passed, evidence: `packages/desktop/.e2e-artifacts/desktop-e2e-20261103072354051-p27008-4b1f5847ed2c0020`.

Supplementary isolated runtime: 56 Node/Electron items and 5 Chromium default credential repository checks pass. Covers public HTTP cache, anonymous/login A/login B/logout, credential errors and illegal characters, identity cache isolation, late responses, redirects not sending credentials outward, and browser partial session read-only. Full package, Windows/Linux, phone real devices and production backend are not accepted.
