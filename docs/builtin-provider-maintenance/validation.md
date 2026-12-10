# Config validation and human collaboration

For automated model regression see [the regression-testing design](./regression-testing.md): maintain test Provider configs, the test manifest and the case library, auto-select cases from model properties and options, and generate reports after runs. How it runs and the scope of the first real-validation round are in that doc; the full maintenance validation spec follows.

## Validation layers

| Layer             | What it proves                       | What it cannot prove                 |
| ----------------- | ------------------------------------ | ------------------------------------ |
| Official sources  | declared models, protocol, params and lifecycle | actually available for a given account/region/plan |
| Decoder/Schema    | file structure, fields and value domains are valid | every model is ultimately complete and the remote supports these params |
| Resolver/Map tests | coverage order, complete execution config, param mapping | the vendor actually accepts the request |
| Local HTTP/replay | request encoding, stream consumption, tool loop and config wiring | current public endpoints, key permissions and real model behavior |
| Real API          | the tested entry, model, protocol and account this round | other plans, regions, protocols, or future availability |
| Product E2E/package validation | UI config through to the target execution chain and real resources | every vendor and platform passing |

Every layer records its scope and date. A successful `GET /models`, a creatable SDK, or one passing connection test must not be written up as full Agent support.

## Real-validation priority

Confirmed 2026-11-04: real-API validation resources go first to the Providers with the most real traffic, and within those entries cover the current flagship models and this change first. Maintainers provide the traffic scope and the test manifest records what was actually chosen; do not guess traffic by brand fame, and do not auto-walk the whole builtin catalog.

Other entries still complete official-source verification, two-environment config, rule parsing, and param-mapping checks, and prepare a ready-to-run list, explicitly marked "real API not executed". Missing credentials or falling outside the current validation scope is not a call failure and does not require new models to default off; additions that follow the maintenance principles may still be submitted. OpenAI Luna/Terra are in the to-be-verified scope this round and are not auto-mixed into the priority list.

When verification conditions exist later, reuse the existing Spark execution chain for follow-up testing, 1 pass per item by default; one pass covers only that entry and model. Publicly distinguish "static checks passed", "real call passed", and "delivered"; never extend a partial set of Provider results into full verification.

## Human handoff for API keys

First finish the credential-free sources, spec, tests and candidate diff, then give collaborators an actionable request: vendor, specific product/region, model list, plain API or plan key, required permissions, estimated request count, cost ceiling, and test-data use. New subscriptions, top-ups and quota increases need human confirmation; never expand spending on your own for "full verification".

Collaborators enable the product in the official console, confirm model permissions and balance, and deliver through the approved Secret manager / restricted local config. When env vars are needed, record only the variable name for the process to read; never write keys into command args, chats, Git, MRs, screenshots, or logs. Prefer temporary keys with minimal permissions and revocability, and revoke or return them to management per the agreement with the collaborator once validation ends.

The test environment does not automatically provide free keys: the plain templates in the current test JSON still use the official vendor addresses. API keys, Coding Plan/Token Plan keys, and web-login entitlements are not interchangeable; confirm each separately even for the same brand. Record insufficient permissions, insufficient balance, unsupported region, rate limiting, service outages, and param errors separately; they must not all be attributed to model incompatibility.

The credential state and real-run results of each entry are recorded in [the regression spec](./regression-testing.md); never infer that other product entries are verified from an existing key of one brand, and every new observation still needs this handoff. When a key cannot be obtained, list a separate real-API pending item; models that fit the scope and existing integration capability can still prepare a config MR under the default-enable principle, with no extra exception request for the missing key. Never fabricate pass records, expand an existing validation scope, or dynamically launch on your own.

## Minimal real-request matrix

After credentials arrive, trim this real-request matrix to the change scope. Confirm each added/changed member ID is callable; cover param and protocol differences one by one, and never let one flagship model stand in for a whole brand. Without credentials, mark items as not executed honestly; this does not automatically require the model to default off.

| Scenario     | What is verified                                                             |
| ------------ | -------------------------------------------------------------------------------- |
| Connection and basic stream | actual URL/protocol/headers, model identity; the stream ends normally with usage and finish reason; a mid-stream error is not success |
| Tool loop    | declared tools → streamed param assembly → tool result returned → answer continues; tool IDs/message order correct |
| Thinking levels | the final Map Body for each public value, especially off/min/max levels and models that cannot turn it off |
| Output limits | verify the cap and an explicit budget separately, with illegal values failing clearly; no silent truncation or secretly retrying with a padded budget |
| Media and structured | verify the images, video, audio, PDF, and JSON Schema declared/adjusted this time separately; mark untested items |
| System and history | when MCS, reasoning history, encrypted content, or a new protocol is involved, check multi-turn replay, tool follow-up turns, and system-message handling |
| Adjacent variants | base/Flash/FlashX/vision/aggregation prefixes and suffixes; confirm rules are not cross-applied |
| User config    | inherited-value refresh, explicit personal overrides kept, default enable/disable, existing instance address/name and saved selection |

Use minimal prompts and test attachments with no personal information. Million-token context and max-output stress tests need a separate budget; do not send full-capacity requests by default to validate config values. A normal smoke does not claim to cover capacity upper bounds. Record realtime latency and rate-limit fluctuations as observations, and do not mask config problems with casual sleeps.

A product connection probe proves only the connection steps it actually ran and is not automatically equivalent to the matrix above. To adjust the probe budget, first verify the value, request path and success criteria against the current code, record the intended behavior change in this directory and add regression coverage; do not treat historical suggested values as current facts.

## Repo check entries

App business unit tests are retired, and Provider config and downloaders are also in that scope; do not restore the old `packages/provider*/test/`, services, or UI business tests. Historical pass records only prove the version of that time, not that the coverage still exists. The CLI regression tool, desktop E2E and engineering checks continue to be maintained.

Run the following commands from the repo root, choosing the validation scope by change:

```bash
pnpm provider:config:check-test
pnpm typecheck
pnpm lint
pnpm architecture:check --changed
```

Load the production and test Releases through the existing product Decoder/Resolver and the auto-regression tool, checking the complete execution config, param mapping, and explicit user overrides. Model regression uses the test manifest in this directory, and desktop inheritance and selection use the existing E2E; do not treat the generation sync check as model-capability verification, and do not build a separate product implementation.

For ordinary code changes run `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed` and `pnpm test:engineering:affected --base <base commit>`. For CLI code also run `pnpm --dir apps/spark-cli typecheck` and `pnpm --dir apps/spark-cli lint`, and use its package scripts/Turbo to select tests of affected packages and callers; the root engineering checks cannot replace CLI tests. When the CLI scope cannot be determined reliably or shared test infrastructure changed, run `pnpm --dir apps/spark-cli test`.

For APP interaction changes, add desktop E2E scenarios first, then implement; cover new instances, existing-instance inheritance, explicit override preservation, model selection, and the real execution chain, adding mobile paths per impact. Keep scenarios, spec and test cases consistent; validate with `pnpm test:e2e`, scoping to the actually affected specs, and do not treat one passing local HTTP fixture as vendor public-network verification. Visual changes also need desktop/mobile, light/dark themes, and relevant language checks. When an environment is missing, list the unverified combinations instead of writing everything as passed.

For two-environment build or generation-strategy changes, also run the engineering tests of the corresponding build and generation scripts under `scripts/test/`. Use temporary Releases with different content to verify environment priority, missing/bad files, same-environment content updates, resource refresh when JS already exists, SEA, and the final embedded content. Decode both real JSON files separately; do not bill a paid model for build verification.

Pure docs changes only check links, commands, references, and consistency. Pure config changes of vendor templates and models are accepted on two-environment config, rule parsing, request params, personal overrides, and legacy-config protection as the core, and do not default to requiring the full desktop E2E suite. When APP interactions change, still run the corresponding E2E above.

Commit judgment distinguishes problems introduced this time from problems already in the integration baseline. Failures introduced by this change must be fixed; failures independently reproducible on the same staging baseline, confirmed unrelated, and already reported may be recorded with scope, evidence, and follow-up status, then the commit/MR continues without expanding the task or blocking delivery over them. Failures that cannot be attributed keep being investigated and must not be written as unrelated directly; never write failures or unexecuted items as passed.

Push keeps the `pnpm verify:pre-push` gate; do not bypass hooks. The gate checks the workspace, Lint, schema, architecture, and affected engineering tests; use the actual push baseline, and do not restore the retired App unit-test entries. Do not run full engineering or CLI tests without an explicit request.

## Evidence retention

Record time, commit, production/test, config revision/hash, templateId/modelId/protocol, account product and region (no personal identity), cases, and pass/fail/not-executed. Keep request/response evidence with redacted params, status codes, finish reasons, and necessary logs; clear Authorization, Cookie, Key, signed-URL query, private prompts, and reasoning bodies. When replay is needed, first check which fields the collector actually saved, then redact, manually review, and verify it replays; never commit raw network captures directly.

The validation record of one entry must not be reused as a pass conclusion for another plan or aggregation site. For failures, first keep a minimal repro and run logs, distinguish rule, Adapter, permission, and upstream problems, then decide whether it is a config fix or needs a design change.
