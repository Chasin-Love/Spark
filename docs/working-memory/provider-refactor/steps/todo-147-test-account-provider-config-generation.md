# Todo147: Generate test account addresses from the production config, and complete test-domain signing admission

Status: implemented, targeted verification and re-review done; no real model service was requested.

## Scope

- The production Built-in JSON is the single editing source; a script synchronously generates the test JSON, transforming only the four kinds of account Provider URLs and their site rules.
- The test config keeps the production site rules (manual templates still use them); derived rules are generated per URL, with capabilities and priorities unchanged.
- revision stays in sync; no user config is modified, no online config is published, and no runtime URL rewriting is added.
- Signing adds two explicit z.ai test hostnames; bigmodel.cn keeps the existing matching.
- Trial / off-peak still send no Sig; other signing, auth and Header behavior stays.

For the detailed rules and commands see the [dual-environment build Spec](../../../builtin-provider-config-build-environments.md).
This ruling follows Todo146's "the two copies start identical"; the test JSON is no longer maintained independently afterwards.

## Acceptance

- [x] The script regenerates repeatably with the production source unchanged; new models / capabilities sync over; a stale check fails and writes no file.
- [x] The real two Releases' eight account addresses match the corresponding models' effective configs; manual templates and other fields are kept.
- [x] Test-domain manual Key requests actually go through the same gate, same-origin handshake and Sig; pseudo-domains, closed-gate and HTTPS boundaries are covered.
- [x] Both vendors' trial / off-peak on the test domain use real-shaped JWTs, with neither streaming nor non-streaming entering signing.
- [x] Related tests, types, lint, architecture and re-review are done; untested real-environment items are recorded honestly.

## 2026-09-14 verification and re-review

- The Node generation contract: 7 passed; the existing build contract: 13 passed, both wrapped in Vitest for daily regression.
- The SDK signing set: 70 passed, injecting a local transport to capture real SDK requests, asserting the same-origin handshake, the final Sig and the test-domain JWT exception; no real account is consumed.
- The test JSON differs only in 8 account URLs and 7 derived site rules; the production JSON is unmodified.
  After a full Release decode of all built-in models of the eight accounts, the test / production effective model configs match.
- Root and adapters type checks passed; root lint 0 errors, 42 pre-existing warnings; architecture 0 violations; the changed files' format check passed.
- Extra recheck of `model-execution.test.ts`: 31 passed, 3 pre-existing failures. After temporarily restoring the execution file to HEAD
  (diff confirmed empty), rerunning still shows the same three failures: an old test expecting the official manual Key not to be signed, and two cases that declare no
  accountMode and are actually constructed by the fixture as api-key Start / Off-Peak cases. Those old tests were not modified and the product fix was not expanded.
- The adapters whole-package lint is still blocked by pre-existing max-lines violations in other unmodified files; the files changed here pass lint individually.
- There is no UI, user data, message sync / execution-authority change, so no new interaction E2E; no real test-account networked request or fully signed installer was executed.
- The build only consumes the generated files and never silently rewrites them; the production config, templates, model rules, personal overrides and signing exception order re-reviewed with no unexpected changes.
