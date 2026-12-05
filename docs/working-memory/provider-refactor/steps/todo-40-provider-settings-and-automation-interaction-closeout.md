# Todo 40: Provider settings and Automation model interaction closeout

> Verification-ownership update (2026-09-09): this document's remaining under-tested/failed/manual-promotion items are uniformly handed to [Todo102](todo-102-verification-debt-closeout.md), closing the standalone verification scheduling in this document; historical evidence is kept, and the handover does not mean the tests passed.

> Follow-up Desktop graphical E2E under-testing is uniformly closed out by Todo 78; this Todo is no longer scheduled separately.

> Status: completed (Desktop real-machine E2E blocked by the current Linux environment lacking `xvfb-run`)
>
> Date: 2026-08-28
>
> Source: Provider Settings real-machine experience, Team Plan upgrade entry and Automation new-task regression

## 1. Goal

This Todo closes out five already-ruled interaction problems, adding no Provider, Model or Automation intermediate abstraction:

1. Restore the Coding Plan upgrade entry's original three dimensions of intent: Family, personal/team Audience and the specific Team Plan;
2. Restore the Provider settings page to the standard `max-w-4xl`, keeping only the Model Config dialog's standard `max-w-2xl` widening;
3. Delete `modelsReadOnly`, which bundled model editing, enable/disable, add/remove and connection testing together;
4. Account Provider hides only Endpoint, API Schema and account credentials; models keep using the standard Effective Model editing capability;
5. Automation no longer has the `inherit/default model` virtual state; new tasks directly pin a concrete model and reasoning.

## 2. Coding Plan upgrade intent

```text
Selected Account Provider
├─ provider family  -> Z.ai / BigModel
├─ plan audience    -> personal / team
└─ team plan key    -> concrete Team Plan (team entry only)
          |
          v
CodingPlanUpgradeDialog
          |
          v
Embedded Website URL / Bridge
```

- The Team Provider ID must enter the Coding Plan upgrade entry's normalization boundary and must not be normalized to `null` at the dialog entry; this should not add the Team Provider to the static plan navigation candidates;
- `providerId` keeps determining the website Family;
- `initialAudience` keeps determining the personal or team page;
- `initialTeamPlanKey` keeps expressing the specific team plan the user clicked;
- the Status Card must not hardcode all upgrade/renewal entries as `personal`;
- the WebView must explicitly receive the purchase-start intent; Telemetry's `purchase_audience` cannot double as the routing protocol;
- the management entry keeps using the personal/team management URLs in the Family Spec, separate from the purchase WebView's responsibility.

## 3. Provider settings page model behavior

```text
model.builtin
├─ true  -> Model ID fixed, undeletable
└─ false -> Model ID editable, deletable

all models
├─ can edit the Personal Model Config Overlay
├─ can toggle enabled
├─ can participate in ordering
└─ can run a connection test when a formal test handler exists
```

- Delete `modelsReadOnly` and its entire propagation from Account Detail to Model Row;
- delete the model test's UI guess-gating on the form API Key, `readOnly` and `model.executable`;
- the test button shows only when a formal test capability exists, and disables only while a request is in flight;
- execution failures return a clear error from the formal Model/Registry test chain;
- Account Team / Individual / Start pages do not show Endpoint, API Schema or account credentials;
- the Account Provider's model list directly shows the Effective Provider Config and allows standard Personal Overlay editing;
- a Built-in API Key Provider can still show and lock the Built-in-owned Endpoint/API Schema; field-level read-only capability is not deleted.

## 4. Layout

- The Provider Settings page restores the shared `max-w-4xl` content width;
- the Model Config dialog keeps `max-w-2xl`, no further widening;
- do not fix dialog or detail internal scrolling by widening the whole page;
- Desktop, Web and narrow windows keep using the existing responsive and independent-scroll structure.

## 5. Automation concrete model

```text
Target Host ModelSelectionView ready
              |
              v
preferredSelection
              |
              v
concrete providerId / modelId
              |
              v
the model Option Spec's default reasoning
              |
              v
save the complete modelSelection
```

- Delete `INHERIT_MODEL_VALUE` and the "default model/follow Workspace" copy;
- new tasks, old edit records missing a model, and after switching the target Workspace, use the target Host's
  `preferredSelection` to initialize the concrete selection;
- the UI always shows the concrete model and concrete reasoning;
- after the user picks a model, it is no longer overwritten by later View updates;
- without a `preferredSelection`, keep an explicit unsubmittable state, creating no implicit default;
- the Create input always writes the complete `modelSelection`; Update keeps allowing `null` only as the existing protocol's explicit clearing value,
  and this form no longer generates that value;
- after the selected model changes, reasoning is corrected per the target model Option Spec; Automation uses the model default tier,
  not reusing the minimum-tier rule of auxiliary-model tasks.

## 6. Tests and done criteria

- Unit tests prove a Team Provider can open the WebView with the corresponding Family, Audience and Team Plan Key;
- unit tests prove Z.ai / BigModel and personal / team URL start intents do not cross-wire;
- Provider unit tests prove Account models are editable, togglable and testable, and Builtin models still cannot be deleted or have their ID changed;
- Automation unit tests prove `preferredSelection` initialization, concrete-selection persistence, Workspace switching and the no-available-model failure state;
- Desktop E2E covers the Team upgrade entry, Account model editing/testing, and Automation submittable without manual model picking;
- run affected unit tests, Desktop E2E typecheck, root `pnpm typecheck`, `pnpm lint` and `git diff --check`;
- Review confirms no new Provider permission DTO, default-model sentinel or second model fact source.

## 7. Implementation result

- The Coding Plan upgrade entry restored `providerId + audience + teamPlanKey`; Z.ai / BigModel and personal/team entries no longer cross-wire;
- the Provider settings page restored `max-w-4xl`, the Model Config dialog keeps `max-w-2xl`;
- deleted `modelsReadOnly` and the model test's UI prejudgment of the form API Key, read-only state and executable;
- Account Provider keeps hiding Endpoint, API Schema and account credentials, but models use standard editing, enable/disable and test capabilities;
- Automation deleted the `inherit/default model` virtual state, using the target Host preferred initialization and saving the concrete model and reasoning;
- Built-in models are still separately guaranteed by `model.builtin`: ID unchangeable, members undeletable.

## 8. Verification record

- Provider / Coding Plan / Automation targeted unit tests: 318 items pass;
- Full unit: 1492 test files, 12730 items pass, plus 1 test file / 25 items of pre-existing skips;
- `packages/ui` TypeScript: pass;
- Desktop E2E TypeScript: pass;
- Root `pnpm typecheck`: pass;
- Root `pnpm lint`: 0 errors (33 pre-existing warnings);
- This round's 28-file format check: pass; root `pnpm fmt:check` is blocked by the repo's pre-existing binary `gb2312.js` and the Electron
  fiddle's illegal HTML, unrelated to this round's files;
- `git diff --check`: pass;
- Automation Desktop E2E finished the production build, but the WebDriver startup phase, lacking `xvfb-run` on this machine, could not create a Chrome
  session; this is a test-runtime environment block, not a scenario assertion failure. Real-machine interaction still needs a rerun on macOS with a display environment or Linux with Xvfb
  installed.
