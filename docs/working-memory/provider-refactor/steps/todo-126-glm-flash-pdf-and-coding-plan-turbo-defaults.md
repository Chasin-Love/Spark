# Todo 126: GLM Vision Badge Display, Flash PDF and Coding Plan API Turbo Defaults

> Status: 2026-09-11 implemented under the whole-batch Goal authorization, local verification/review passed; whole-batch final acceptance pending, online config not released.
>
> Date: 2026-09-11

## 2026-09-12 Addition: Turbo Disabled by Default on the Standard APIs

The user asked for Turbo disabled by default on Z.AI API / BigModel API. `GLM-5-Turbo` is already false; this adds exact `GLM-5V-Turbo` template rules set to false for `zai-standard-api` and `bigmodel-standard-api`, and increments the Built-in revision. It only changes default enablement, without deleting models or changing capabilities or personal overrides; it does not change Coding Plan, Account or third parties. It reuses the existing rule resolution, with no UI, protocol or migration changes, and does not auto-release online config.

Verification: with the real Built-in Source, check both Turbos on both templates are off, 5.3/Flash stay on, personal explicit enable still wins, and template-less third-party defaults are unchanged.

Implementation result: revision 22→23, only two `GLM-5V-Turbo.enabled` sites modified. New cases first reproduced both defaults as true; after the fix, config/integrity/Release: 34 passed total; typecheck passed, lint 0 errors / 42 pre-existing warnings, architecture 0 violations. No UI/execution code changed, no extra interactive E2E; not pushed and no online config released.

## 1. Background and Final Adjudication

The user raised Flash PDF, GLM vision badge and plan Turbo default issues while checking model settings. Reproduced via the real Node Source / rule resolution of the current built-in config, not just reading the JSON:

- GLM-5.3-Flash images and video are already enabled in the general model rules, but PDF is only enabled in the Anthropic Messages model+API rule; under Chat Completions and Responses it is false.
- The `zai-api` and `bigmodel-api` Coding Plan API templates have no GLM-5-Turbo default-off rule. When existing instances keep or manually add this model, they inherit the general `enabled: true`.
- GLM-4.7 general rule disables vision; the official plan site's all-model vision rule then enables it. **The user confirmed this behavior is fine, no change.**
- GLM-5.3 general rule disables vision, the official plan endpoint enables it. The user's latest confirmation: Coding Plan GLM-5.3's image input capability comes from server-side bridging and does not mean native model vision; the difference between GLM-5.3 and Flash here is that currently only Flash has native vision. Therefore **a front-end hardcoded display exception is allowed, hiding the Coding Plan GLM-5.3 vision badge on the model settings page and model select menu, with the underlying capability config unchanged**. This adjudication supersedes the earlier "no hardcoding the vision badge" constraint.

This Todo contains the three confirmed changes below; do not casually change other model capabilities, defaults or UI.

## 2. GLM-5.3-Flash: Enable PDF by Default on All Integrations

Modify `config/provider/zcode-builtin.json`:

1. Add `supportsPdf: true` to `config.properties.inputFormat` in the existing GLM-5.3-Flash general `modelRules` member, alongside the existing image and video capabilities.
2. Delete the dedicated rule in the existing `modelApiRules` that only enables PDF for GLM-5.3-Flash on `anthropic-messages`, keeping no duplicate declaration.
3. Keep using the existing Flash model match expressions and case/prefix-suffix rules; do not redesign model alias matching.

The meaning after the change:

```text
GLM-5.3-Flash general model rule
  supportsImage: true
  supportsVideo: true
  supportsPdf: true
          |
  shared by official and third-party integrations and the three existing API formats
```

- The user explicitly required third parties included; no endpoint whitelist added, not limited to one template.
- Covers the three existing API formats: Anthropic Messages, OpenAI Chat Completions, OpenAI Responses.
- Does not extend to plain GLM-5.3, GLM-4.7 or other models; does not modify image, video or other capabilities.
- Personal explicit config still wins per the existing override rules; do not clear a user's manual PDF-off setting or force-reset manual config.
- This change adjusts the recommended capability declaration; it does not authorize rebuilding PDF attachment encoding, read limits or the Adapter.

## 3. Coding Plan API: GLM-5-Turbo Disabled by Default

In the same file's `templateModelRules`, add one exact rule for each of the two templates:

```typescript
{
  templateId: "zai-api",
  modelId: "GLM-5-Turbo",
  config: { enabled: false },
}
{
  templateId: "bigmodel-api",
  modelId: "GLM-5-Turbo",
  config: { enabled: false },
}
```

- Corresponds to the two manual-Key templates Z.AI Coding Plan API and BigModel Coding Plan API.
- Only changes the default value; does not delete models from or add models to the list, does not modify model IDs, does not forbid users from enabling manually.
- Personal explicit enable or disable still takes effect per existing priority; no migration, no deletion of personal overrides.
- Does not change account-login personal, team, Start, Off-peak Providers; does not change the defaults of standard API templates or third-party integrations.
- Does not widen the template default-off into a general Turbo-off rule, and does not change the Account exact rules.

## 4. Coding Plan GLM-5.3: Hide the Vision Badge

> 2026-09-12 additional adjudication: [Todo137](todo-137-start-plan-glm53-vision-badge.md) brings the experience plan Start Plan into the same display scope; the original implementation scope is kept below.

- Product background: server-side bridging allows GLM-5.3 to handle images, but the model is not native vision; this only corrects the meaning the badge conveys, without revoking the existing image usage capability.
- Display scope: the model list on the model settings page, and the vision badge of the corresponding model in the model select menu. Check the entries of the shared selector; do not fix only the settings page or only the main chat box; desktop and phone Web displays stay consistent.
- Provider scope: Z.ai/BigModel personal and team Coding Plan account connections, plus manual Coding Plan API Key providers.
- Only matches GLM-5.3 in the above scope; GLM-5.3-Flash keeps its vision badge, other providers and models unaffected.
- Per the product requirement, make a front-end display exception; the two pages reuse the same display judgment, without changing the general capability facts; do not change `supportsImage` to false, and do not filter out the whole model just to hide the badge.
- Image upload, input format config, attachment support, server-side bridging and actual model requests all stay as-is. No new capability Schema, protocol fields or data migration, and no rebuilding of the native-vs-bridged capability system on this occasion.

## 5. Release and Implementation Boundary

```text
Built-in model / API / site / template rules
                 |
           existing personal override rules
                 |
          resolved by the same Resolver
                 |
         read by the existing UI and execution chain
```

- After completing the built-in config changes of sections 2 and 3, increment the builtin `revision`, keeping the existing release and refresh mechanism; check the latest revision when implementing, do not hardcode the version number seen during this investigation. The section 4 pure front-end display change itself does not need a builtin revision increment.
- Does not change `schemaVersion`, Schema, protocol, file layout, data tables or migration flows.
- Does not modify GLM-4.7 vision or the official plan's all-model vision site rules; GLM-5.3 only allows the vision-badge display exception defined in section 4, its actual capability unchanged.
- Does not implement the question mark and copy of [Todo125](./todo-125-model-settings-help-copy.md), and does not change the model settings layout.
- Does not auto-release online config or push code; this authorization only records a todo.

## 6. Implementation and Acceptance

After the implementation is authorized, follow the repo's test-first and architecture gate requirements. Prefer reusing the existing builtin integrity, alias, template and personal override tests under `packages/provider-node/test/`.

- [ ] First build failing cases: Flash non-Anthropic-format PDF default should be true; both plan API templates' Turbo default should be false.
- [ ] Actually load builtin and resolve: official/third-party, three API formats, existing case and prefix/suffix Flash aliases all get PDF=true; plain GLM-5.3 and GLM-4.7 are not widened.
- [ ] Verify personal explicit PDF=false still wins; manual config mode is not reset by recommended updates.
- [ ] Both Coding Plan API templates' Turbo default false, still enableable after personal explicit enable; other models, standard APIs, third parties and Account personal/team/Start/Off-peak default behaviors unchanged.
- [ ] GLM-4.7's original site vision results and GLM-5.3's original actual capability config stay unchanged.
- [ ] Add display cases first: GLM-5.3 on personal/team accounts and manual Coding Plan API Key shows no vision badge on the settings page and model select menu; Flash on the same entries still shows, other Providers/models not accidentally affected.
- [ ] Verify image input and capability editing still work per the original config, actual capabilities unchanged by hiding the badge; add browser verification of the two display entries, covering desktop/phone layout, themes and i18n, and do not write a single component pass as whole-app acceptance.
- [ ] Update old test expectations and revision assertions affected by the final config, complete related regression, `pnpm typecheck`, `pnpm lint`, architecture checks; maintain related E2E per repo requirements. Verify in risk batches of the three items, not repeating the full regression for each small change.
- [ ] Record execution results and unverified scope truthfully. Rule resolution passing does not mean real model endpoints accept PDF, nor that verification is done on all UIs and platforms.

## 7. This Round's Landed Results

Three items implemented: builtin revision 20→21, the Flash general PDF declaration replacing the Messages duplicate declaration; the two manual plan templates gained exact Turbo default-false rules; UI shared shouldShowModelVisionBadge, wired into the settings card and all buildRegistryModelSelectGroups consumption entries.

### Implementation Evidence and Re-review

- Tests red first: non-Messages Flash PDF, plan template Turbo and the three kinds of plan vision badges: 5 failures total; after the fix, 96 unit tests in 6 files passed. The real Node Built-in Source/ordered rules covered three formats, official/third-party, prefix-suffix/case; normal personal overrides and manual-provider-model all keep PDF=false. Standard API Turbo was already default false; the test draft's wrong assumption was corrected, not changed to true.
- Two browser cases passed: 390 Chinese light / 1200 English dark, each checking personal/team account/manual plan Key, the settings page and the real ModelConfigSelect menu both hiding GLM-5.3 vision and keeping Flash. Underlying supportsImage still true; upload/encode/request code untouched. Screenshots `/tmp/zcode-provider-settings-batch/vision-*.png`.
- Root typecheck, lint (0 errors / 41 warnings), architecture (0 violations) passed. Review against old rules: GLM-4.7/GLM-5.3 capabilities and Account exact rules, name lists all unchanged; the model select item's supportsVisionInput is only for badge consumption, not part of attachment execution validation.
- Browser verification is of an isolated shared component, not the real phone Host/Electron full chain; no real PDF service was requested, no online config released. The Chinese-font limitation follows this batch's record; overall final review still pending.
