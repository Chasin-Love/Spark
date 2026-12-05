# Kimi K3.1 Pro: entries and config contract

Status: implemented / pending-key-validation

## Scope

Verified 2026-10-26. After merging the latest staging, the 8 members below were added on top of revision 35 on the original provider extension branch, formal/test synced to revision 36, all enabled by default. All old members, enablement, ordering, endpoints, capabilities, and sharing rules are kept; new members sit at the head of each template's enabled group, and no existing session is switched. The additions use only exact templateId/modelId overrides and do not widen the K3 family regex.

| Template         | New model IDs                          | Existing protocol |
| ---------------- | -------------------------------------- | -------- |
| moonshot-kimi    | kimi-k3.1-pro、kimi-k3.1-pro-highspeed | Messages |
| kimi-code-cn     | k3.1-pro、k3.1-pro-highspeed           | Chat     |
| kimi-code-intl   | k3.1-pro、k3.1-pro-highspeed           | Chat     |
| openrouter       | moonshotai/kimi-k3.1-pro               | Messages |
| opencode-go-chat | kimi-k3.1-pro                          | Chat     |

The plain API and Coding Plan use different model IDs and credentials. OpenRouter and Go have no standalone Highspeed IDs, so the original-vendor catalog is not copied; Zen, SiliconFlow, and the Bailian plan's public catalogs do not list them yet, so no guessed members are added. No new Provider template, Adapter, auth, or SDK change is needed.

The later revision 37 only adjusts the template blocks' positions per [供应商展示顺序](./configuration.md#供应商展示顺序) (vendor display order); this page's revision 36 model-addition contract and member order inside templates stay unchanged.

## Parameter and evidence boundaries

- The original vendor and Kimi Code support low/high/max, force thinking, and offer no none/disabled. Plain API Messages reuses the existing output_config.effort mapping with output field max_tokens; Kimi Code Chat uses reasoning_effort and max_tokens. Messages' responses keep the existing thinking/text/tool_use and signature contract.
- Kimi Code officially defaults to high when "effort is not passed"; plain API Chat officially defaults to max. When Spark proactively selects a new model, it picks the last item of the tier list per the existing contract (the highest tier, max) and sends it explicitly; this is not the same as inheriting the vendor's omitted-parameter default. This round adds no default-tier field, reorders no tiers, and changes no selection logic.
- The OpenRouter catalog lists low/high/max/none with default max, but the original vendor forbids disabling thinking. The first batch explicitly offers the low/high/max both sides agree on, and does not treat the catalog's none as a verified capability of this Messages path; disabling thinking awaits explicit protocol/real-request evidence for this entry. The existing Messages effort mapping is used.
- Go's official catalog and interface table already list kimi-k3-1-pro, and the Chat path is reusable; the first batch follows the existing Go K3 max-tier request contract, sending only reasoning_effort=max, and does not infer the aggregated entry's full tier set from the original vendor. Other tiers await Go-specific evidence. The original template addresses stay in use; no existing endpoint migrates.
- All eight entries have a 1,048,576 window. Kimi Code's actual window and Highspeed entitlement depend on the plan. OpenRouter's output cap uses this entry's catalog value of 943,718; the rest keep the 131,072 request budget, a conservative config budget, and the plain API Chat maximum of 1,048,576 must not be copied to Messages, Coding Plan, or Go.
- All eight declare text/image/video input and tool calls; audio/PDF/native search are not declared; OpenRouter declares structured output per its catalog, and other entries do not infer it from Chat capabilities for now. A model supporting media does not mean the client gained media upload features.
- A missing real Key does not block the additions or enablement; no claim is made that streaming, multi-turn tools, permissions, quota, or capacity boundaries were verified.

## Official sources

- [Kimi plain API catalog](https://platform.kimi.com/docs/models): the two plain API IDs.
- [K3.1 Pro quickstart](https://platform.kimi.com/docs/guide/kimi-k3-1-pro-quickstart), [reasoning effort](https://platform.kimi.com/docs/guide/use-reasoning-effort), [Messages](https://platform.kimi.com/docs/api/messages): original-vendor parameters, response and request fields; the Messages page already has K3.1 Pro call examples.
- [Kimi Code models and plans](https://www.kimi.com/code/docs/en/kimi-code/models.html): two regions, two new models, permissions, windows, and tiers; the official default was updated from the earlier material's max to high.
- [OpenRouter catalog](https://openrouter.ai/api/v1/models), [model page](https://openrouter.ai/moonshotai/kimi-k3.1-pro): exact IDs, capacities, media, and optional parameters; the none discrepancy with the original vendor stays pending verification.
- [Go catalog](https://opencode.ai/zen/go/v1/models), [Go official protocol table](https://opencode.ai/v2/docs/console/go/): the new model uses Chat; the [Zen catalog](https://opencode.ai/zen/v1/models) does not list it yet.

## Acceptance and retained boundaries

Both environments verify separately: exact members/enablement, final capabilities, the actual request patch for every selectable tier, no disable-thinking tier, unchanged old config semantics and ordering, personal overrides taking precedence, and template rules not polluting same-named custom entries. When maintaining the existing member-inventory tests, only these eight identities were explicitly added; the old frozen digest stays, and the revision 35 config is additionally frozen so loosening the addition filter cannot mask existing changes.

Real-Key verification must cover plain/plan and domestic/international permissions separately: streaming responses, at least two tool-loop rounds with thinking history returned, media, request budgets, and plan caps. The original-vendor docs advise creating a new session when switching models; this round builds no session migration, auto re-selection, or online rollout.

## This round's verification status

After merging staging `90c8ee76c6`: 33 provider-config-related test files, 382 tests passed, 20 of them new from this spec; typecheck, lint (191 pre-existing warnings, 0 errors), the architecture gate, formal/test config sync check, and the inventory/digest/this-directory link check all passed. The new scenarios first confirmed the old config fails, then verified the new config passes.

Affected unit tests ran from the task starting point `dd10b6e7bf`: 1,922 test files selected, reporting 1,909 passed, 9 failed, 3 skipped, plus one worker out-of-memory error; the test report shows 21,117 passed, 7 failed, 48 skipped. It was not run as or changed into a full root unit test run. Failures:

| Check                                                                  | Result and boundary                                                                                                     |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `desktopE2EContainerScript.test.ts`                                    | The Docker doc table format mismatches the exact assertions; still fails on rerun.                                      |
| `e2eRuntimePaths.test.ts`                                              | Six E2E sources contain forbidden system temp paths; still fails on rerun.                                              |
| `r3RemoteSpecInventory.test.ts`                                        | The queue lacks the damaged-release case; still fails on rerun.                                                         |
| `reactStableReferences.test.ts`                                        | `SettingsScopeDevice.tsx` inlines a Context object; still fails on rerun.                                               |
| `e2eDesktopBuildCache.test.ts`                                         | The dev-only variable `SPARK_REACT_SCAN` is hit by the whole-file scan; the check and the variable list were never reconciled; still fails on rerun. |
| `remoteFrontendOssPublish.test.ts`                                     | CI already added a desktop-preview include; the test's exact list was not updated; still fails on rerun.                |
| `projectPrimaryRootUnresponsive.test.ts`                               | Fails in the batch run; passes when rerun alone.                                                                        |
| `storagePreparationProtocol.test.ts`, `dev-cua-plugin-runtime.test.ts` | Missing the CLI's adapters/contracts build dependency; attempting a frozen install of CLI dependencies failed because the existing lockfile lacks `@withfig/autocomplete@2.692.3`. |

The tests, sources, and input files behind these failures are all identical to staging `90c8ee76c6` and were not modified this round; the lockfile was untouched and the fix was not expanded into unrelated features. Rerunning those nine test files in a standalone worktree on the latest pure staging `e06710b7bd`: six assertions still failed, two CLI dependencies still could not load, and the directory probe passed; the result was 186 passed, 6 failed, 2 files failing to load. This evidence confirms the failures do not depend on this branch's provider changes, and maintainers have reported them to the responsible owners.

Confirmed 2026-10-26: these baseline failures, unrelated to this change, do not block the config commit/MR. The failure facts stay recorded, and delivery continues per [验证范围与提交判断](./validation.md) (validation scope and commit judgment); no claim of an all-green repo-wide check. The branch keeps merging into `e06710b7bd`, and pushed affected unit tests are judged against that integration baseline; real-Key verification still awaits manual cooperation.

Re-verified after merging the latest staging `e06710b7bd`: 33 provider-related files, 382 tests passed; typecheck, lint (191 warnings, 0 errors), the database schema compatibility check (8 cases plus both databases' actual schemas), architecture tests (36 cases), and the architecture gate all passed. Formal/test config sync and the doc inventory check passed.
