# Provider Settings Experience Issues Record (2026-08-27)

## 1. Purpose

This document records the issues found during the first round of macOS real-package dogfooding of the Provider Refactor. Handling principles:

- Issues that do not change the existing Provider / Model Config, Overlay or Registry abstractions are fixed directly and pinned by tests;
- Issues involving Account Overlay, plan benefits or the model-availability source of truth only get runtime evidence and code boundaries recorded, waiting for a decision;
- Do not mask domain problems with UI fallbacks, forced enabling or bypassing the Resolver.

## 2. Fixed Directly

| Issue | Root cause | Contract after fix |
| --- | --- | --- |
| Historical Provider name duplication blocked unrelated saves | Saving re-ran the uniqueness gate over the entire Effective Provider set, so migration-leftover existing duplicates blocked saving any Provider | Only newly introduced duplicates from this name change are forbidden; existing historical duplicates do not block other saves |
| Empty Base URL could not save a draft Provider | The Renderer serialized empty input as `baseURL: ""`, rejected by the URL Schema before the Resolver judged completeness | Empty values do not write `baseURL`; the Provider can be saved but not executed; non-empty illegal URLs are still rejected |
| Provider / Model rows could not be dragged as a whole | The Provider relied on a standalone grip; the Model's custom Pointer Sensor also misjudged the row-level `role=button` auto-added by `useSortable` as an interactive control | Provider and Model names, icons and non-interactive whitespace can all start a whole-row drag, real controls excepted; text selection is disabled while dragging |
| The model dialog let drags pass through to background models | The Radix Dialog renders through a Portal, but React events still bubble up the component tree to the model row's DnD activator | Dialog content, overlay and explicit `data-no-model-drag` areas cannot start background sorting |
| Model row info and switches arranged confusingly | Summary and actions had no stable layout boundary | Context follows the Model ID directly; the switch is fixed at the model row's far right; the model row offers no per-field "restore default" |
| Provider enable/disable shown twice | The status tag and the action button each took their own space | One button both expresses the current state and performs the toggle |
| The model editor disguised inherited values as Personal input | The Draft initialized from the Effective Config; JSON additionally repeated read-only values | When a Personal input is empty, the inherited value only shows as a placeholder; the duplicate read-only JSON area was removed |
| The model editor was too deep and nearly full-screen | Common fields were mixed into the "Advanced" collapse, and the dialog's max height approached the whole viewport | "Advanced" was removed; desktop uses a centered medium max height, scrolling only the content area |
| The model editor field order did not match usage frequency | Max Output and input/output formats ranked after capabilities and complex JSON | `Model ID/enabled -> Context -> Max Output -> Input -> Output -> Capabilities -> Advanced Config` |
| Inherited values could only be restored field by field | No model-level entry to clear the Personal Overlay | The Footer offers "Restore All Defaults", clearing that model's Personal Model Config Overlay before the user saves |
| Domestic Providers ranked late in the add menu | The menu directly used the Built-in config order, which put overseas Providers first | Built-in config and the add menu uniformly list domestic Providers first, then overseas Providers |

## 3. Personal Config Source and Official Name Check

The pre-migration and pre-cleanup backups kept on the Pro machine prove:

```text
old ~/.spark/v2/config.json.provider
        |
        | Provider V1 importer
        v
new config.json.providers + modelConfigRules
```

The pre-cleanup Personal Config was not the new Official Config content itself, but the result left after the migrator projected the old config into the new Personal Overlay,
containing at the same time:

- the old version's editable `builtin:*` Provider configs;
- user-created custom Providers;
- the user's Personal overrides of standard Provider order, model members and model attributes.

So the old Coding Plan duplicate names in the screenshots are migration leftovers, not the current Official Config creating another same-name Provider. The current
`config/provider/zcode-builtin.json` Provider labels were checked unique; Z.ai / BigModel's API, Individual, Team, Start and
Idle Plan use different names. The Personal Config cleanup done to continue dogfooding kept a timestamped backup and is restorable.

## 4. Pending Decision: Team Plan Valid but Account Provider / Benefits Display Unusable

### 4.1 Runtime Facts

Pro's `~/.spark/v2/logs/2026-08-27.log` shows, after the same Team Plan selection, all at once:

- Settings persisted `bigmodel -> team-coding-plan`, including product, organization and project;
- Team Plan project validation hit the selected project, and the organization list was non-empty;
- The Team Plan quota interface returned business success with quota data;
- but Usage entitlement recorded `organizationId/projectId` both `null` for `account:bigmodel-team-coding-plan`, then reported no usable authorization found;
- the Registry had only published one Personal Provider before this, with no Team Account Provider observed entering the executable set.

This proves "the account does have a Team Plan" and "the page shows fetch failed" are not a true/false conflict of the same upstream request, but a break when the plan-selection fact entered different consumers.

### 4.2 Current Chain

```text
setting.json
providerFamilyConnectionSelections.bigmodel
{ kind: team, organizationId, projectId, productId }
          |
          +-------------------------------+
          |                               |
          v                               v
Account Provider Resolver          Settings Usage entitlement
  -> Family availability             -> from ProviderSettingsView
  -> Team project/quota success          look up Account Access in reverse
  -> generate Account Overlay          -> measured null org/project
          |                               |
          v                               v
Effective Provider / Registry       "Coding Plan benefits temporarily unconfirmable"
```

`createAccountProviderConnectionResolver()` itself reads the Family selection directly, creating the Team-scoped
`ZhipuAccountAccessConfig` only once available. But the Renderer's `resolveAccountProviderAccess()` only accepts results already present in
`ProviderSettingsView.effectiveConfig.access` that also pass the full Account Access Schema. In other words, the benefits UI
re-uses the Account Overlay's output as its own access input; once the Overlay has not successfully published a complete access, the page cannot use
the Team selection already present in `setting.json` to explain the failure.

### 4.3 Fixes That Cannot Be Adopted Directly

- Do not force-mark the Provider as enabled in the Renderer just because the Team quota request succeeded; that would bypass the Account Overlay.
- Do not let the Usage UI assemble a new `accessId` or Account Config itself; that would create a second source of Account Access facts.
- Do not fall back to a fixed Provider ID or default model when the Registry is empty; that would break the Provider / Model identity boundary.

### 4.4 Questions to Align Next

1. Where exactly the complete access is lost between Team selection and Account Overlay publication; observable evidence needs to be added to Connection Result / Overlay publication and the measurement reproduced.
2. Whether Usage entitlement should keep consuming Effective Account Access or should consume the account-connection domain's selection facts; the two responsibilities need unifying, not each assembling its own.
3. When an Account Provider is verified usable but has not entered the Registry, how the Settings View should present the diagnoses "plan valid" and "Provider not executable" at the same time, instead of uniformly showing fetch failed.

Before these questions are decided, this round does not change Account Overlay, accessId, plan model-member constraints or Registry completeness semantics.
