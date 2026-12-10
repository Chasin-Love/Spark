# Todo116: Remove the team-specific Key link, unify the get-Key entry

> Status: 2026-09-12 full-chain re-review, local full-batch gates, and the Pro native-open acceptance from the real settings page to the system browser are done. Phone login console plus remote-control joint real-device testing was not done and is not claimed as passing. Implementation commit: `5123ebc5a5`.
>
> 2026-09-11 user correction to Todo111: fully remove the team-specific fields; hiding the button is not enough.

## Ruling and boundaries

- Access keeps only `apiKeyManagementUrl` as the get-Key link field; the team-specific field's Schema, type, Overlay, serialization, template config and UI pass-through are deleted.
- All preset templates show one “获取 API Key / Get API Key” button; whether a Key is already filled in does not affect the entry, and links are never guessed from account, plan or domain.
- Each template keeps its original `apiKeyManagementUrl`, with no separate personal/team entries. Z.ai Coding Plan uses `https://z.ai/manage-apikey/apikey-list`, BigModel Coding Plan uses `https://bigmodel.cn/coding-plan/personal/overview`; the existing primary links of normal API and other templates are unchanged. It is not claimed that the console needs no team switching by the user.
- Built-in templates stay the default link source; existing config parsing and template details consume the same field, reusing the platform's open-external-link capability; no navigation state or service path is added.
- No alias, migration or lenient parsing is added for the never-shipped dual-entry intermediate state; real user files are not touched. The Schema stays strict and no longer accepts the deleted field.
- Key content, Provider identity, Access type, personal/team signatures, account connection and model config are unchanged; Todo115 is not implemented along the way.
- Desktop and phone Web use the same component and localization; Host attachment, continuous/replayable and sync timing are unchanged.

## Verification

- [x] Updated and ran the failing tests first: the old field is rejected; the single primary link Overlay, clearing, Registry serialization and config round-trip are correct; published templates carry no extra link field.
- [x] Deleted the product code plus the dual-button props and translations; the Builtin revision bumps, existing primary links kept as-is.
- [x] Updated and ran browser interactions: Chinese/English, narrow light / wide dark; with and without a Key there is only one entry, and clicking delivers the config's primary URL.
- [x] Synced Todo111, the design spec and the case matrix, clearing the outdated dual-entry requirement; swept the repo for leftovers, with negative tests and this correction note not counting as implementation leftovers.
- [x] Ran targeted unit tests, browser regressions, typecheck, lint, architecture checks and E2E typecheck in one batch; the code and the records of the time are committed.
- [x] Completed the full review: re-checked every ruling, the field deletion's blast radius and the Provider abstraction boundary, never substituting the earlier preliminary re-review for the final conclusion.
- [x] Completed the full acceptance: checked the single entry, target URL and multi-platform verification boundaries in the real app, spelling out the remaining limits before closing the Todo.

## Implementation and evidence

- Deleted the team-specific chain across Schema, config object, Overlay, Registry serialization and UI; the two Built-in templates dropped the team link, publishing revision 19 → 20. A repo-wide search leaves only tests that reject the old field / assert templates lack it.
- Tests went red first: both manual Access kinds still accepted the old field and templates still carried it, three expected failures total; after implementation, the full Provider / Provider Node suites plus targeted regressions on UI links, form boundaries, Key persistence and template selection passed **42 files, 454 tests**.
- The shared browser component regression passed **2/2**: 390px Chinese light, 1200px English dark, one button with or without a Key, delivering the original primary link; the enable/disable, horizontal drag, delete-failure retry and notice-close assertions stayed. The new clear-Key action was placed after the other actions to avoid racing the test's own async save with the deletion gate; the product save logic was not changed for this.
- `pnpm typecheck`, desktop `typecheck:e2e` and the architecture check pass (0 violations); `pnpm lint` 0 errors, 41 pre-existing warnings. The Builtin integrity test's published-version assertion was updated in sync.
- Preliminary re-review record of the time (the full review was still pending): no new account judgment, standalone link state, signature branch or persistence migration; apart from the deleted field, the original primary link, Key, Access, model and platform open chain stay unchanged.
- Verification boundaries: the browser fixture uses the real shared component and isolated write routes, and the external-open callback records the URL; not verified on Air / a real phone or a signed-in console. No real user data was written, and pending cases were not promoted to formal Electron regression.

## Goal re-review (2026-09-11)

Another repo-wide product-chain search: the team field survives only in the two negative cases that strictly reject it / assert templates lack it. Schema → Access class/Overlay → Resolver serialization → form projection → single button → the existing platform open chain all carry only the primary URL; no frontend hardcoded second link, lenient read or migration. Both manual Access kinds keep the primary URL/clear semantics and the Key, with account identity and signatures unchanged.

Six files, 49 tests rerun and passing (Provider schema/Overlay/Registry/templates, Node codec/actual published config); this batch's 18 browser tests all passed, two of them actually covering single entry, with/without Key and click-delivers-URL. Root types/lint/architecture passed with the 131 suites. Desktop native open and the real phone signed-in console were not actually run, limits as above; the browser callback is not treated as real-device evidence. Merged into the Goal's final application acceptance.

## Pro native-chain acceptance (2026-09-12)

Added pending `provider-key-native-open.test.ts`, K116-N01 passed: isolated real Personal Config → Settings View → the single button → platform interface/preload/main IPC → the unmocked `shell.openExternal` → the system default browser GETting the only canary path on a random local port. Both template instances pass: a normal API Key (non-empty) and a Coding Plan API Key (empty); nothing was visited before the click, the click hit exactly, and the config file bytes were unchanged. It never requests models, signs into accounts or reads other browser pages; the official template URLs' exact values reuse the earlier config/Schema tests.

Log `/tmp/provider-20260912-pro-native-key2.log`, artifacts at `/Users/dev/provider-stabilization-pro.euQzIZ/packages/desktop/.e2e-artifacts/provider-20260912-pro-native-key2/summary.md`. Reused the App built from `fc757c0ec9` in the previous round; this round has no product code change, and the new test plus manifest synced separately. The first run wrote no templateId so no button appeared; after checking the product's “仅模板显示入口” (entry only from templates) rule the fixture was fixed without loosening the UI or Schema. Not promoted to formal regression on my own.

Re-review: the canary can only be reached by the system browser after a real click, not by a Renderer callback stub or a test-initiated fetch; both Access kinds share the same test path, with no new production state/sync/signature branch. Real component clicks at phone width in both themes already have passing evidence; the real phone signed-in console stays outside this proof.

After adding the final assertions “canary 未进入任何 Electron WebContents、主设置页仍在” (the canary entered no Electron WebContents and the main settings page stayed), the rerun passed: `/tmp/provider-20260912-pro-native-key3.log`. That run's network log shows 0 model requests; the full batch of business tests was not rerun for lack of new proof value. Root typecheck, desktop typecheck:e2e, lint (0 errors/42 pre-existing warnings), architecture (0 violations) and the conversation coverage audit passed. `e2e:fixture:check` does not support the settings directory, so the non-passing record is kept per the tool's limits; the manifest's no-provider contract for this case was also checked, without loosening the checker or promoting pending.
