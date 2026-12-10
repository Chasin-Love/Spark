# Todo 107: Provider Settings Feedback, Enable/Disable State and Template Entry Completion

> Status: implementation, combined admission tests and dual-size/theme browser verification complete. 2026-09-10. Implementation/test evidence, per-item boundary re-review and real-environment limits: see [this batch delivery review](./provider-todos-105-113-delivery-review.md).

## 1. Todo Overview for This Round

| Todo | Scope | Status |
| ----------------------------------------------------- | --------------------------------------------------------------------------------- | -------------------------- |
| [105](./todo-105-account-provider-model-list-trim.md) | Remove GLM-5-Turbo and GLM-5.2 from the personal/team Account Provider preset lists | Implemented |
| [106](./todo-106-mcs-capability-rule-correction.md) | MCS support scope, Opus 4.8 default capability, Start/off-peak MCS and native search, one site rule per URL | Implemented |
| This Todo | Delete feedback, connection test close button, vertical-only drag, API Key entry, Provider enabled and the unified status light | Implemented; verification scope in the delivery review |

The concrete requirements of 105 and 106 follow their own docs; a second acceptance checklist is not copied here. 106 was implemented per the "mainstream configuration, official first, do not lower default capabilities for a lagging third party" principle newly added in [Design V2](../design-v2/design.md).

Core product decisions for this Todo are done. If implementation finds that an existing interface cannot carry it or confirmed semantics must change, list the concrete difference separately instead of re-discussing decided items.

## 2. Delete-Model Feedback Must Match the Actual Operation

Symptom: after a model delete succeeds it shows "save successful". The delete path of `InlineEditableProviderCard.tsx` reuses the save text of `runSaveOperation`.

- Share the existing operation feedback mechanism, but give delete its own in-progress/success/failure text, adjusted in both Chinese and English; save keeps using the save text.
- Keep the target Provider/model identity: deleting A must not show the result of B.
- A failure retry must retry the original delete operation, not turn into a save, and not affect other operation hints.
- Show success only when the delete actually succeeded; on failure keep the current error and the existing retry semantics.
- Do not add a parallel Toast system, and do not redo the save transaction under the cover of a text fix.

## 3. Consistent Close Entry on Connection Test Hints

- Both success and failure provide a close button; Chinese/English accessibility labels are complete.
- No close X during the test, to avoid the impression that it cancels the test.
- Keep the original auto-dismiss durations: 3.5 seconds on success, 8 seconds on failure, no auto-dismiss while in progress.
- Manual close only removes that hint; it does not cancel the request and does not affect tests or feedback of other models.
- Keep the pending → success / failure replacement behavior of the same test identity and the existing timer cleanup; do not introduce a second state source.
- Do not modify the already-decided connection test prompt, auth, model selection or request content.

## 4. Provider Ordering Restricted to Vertical Drag

Symptom: dragging a Provider row to the right moves it out of the visible area, and it snaps back on release. The existing drag transform does not restrict the horizontal axis, and the navigation container clips overflow.

- Provider navigation still supports up/down ordering, but the drag visual displacement is restricted to the vertical axis; it must not be draggable to the right and out of sight.
- Reuse the current drag mechanism and vertical constraint; do not solve it by removing the whole panel overflow or enlarging the overlay.
- Keep the existing sortable member scope, persistence and cancel-operation semantics; account groups must not gain unauthorized sorting capability from this.
- Keep click-to-select, keyboard ordering and the keyboard event boundary of inputs/dialogs; accommodate phone touch scrolling so ordering does not swallow normal vertical scrolling.
- This item targets Provider navigation ordering and is not expanded into rewriting model list drag.

## 5. Fill In the "Get API Key" Entry of Preset Templates

The split of Zhipu/Z.ai ordinary API and Coding Plan templates, manual plan Key signing and the personal/team acquisition entries are taken over by the later [Todo111](./todo-111-zhipu-coding-plan-api-key-and-standard-api-templates.md). The general entry rules here stay effective; the concrete template attribution and link choice of these two follow Todo111, to avoid continuing to misassign by the original two template names.

- Only preset templates provide this entry; never guess a URL for any user-created Provider.
- Do not hide the entry based on whether an API Key is filled in: the URL declared by the template is accessible with or without a Key.
- Check the currently maintained template inventory one by one, fill in the gaps, and explicitly cover the Kimi from the feedback; do not fix one company and then declare everything done.
- URL priority: the official stable API Key management/creation page → the official console entry → the official page explaining how to get a Key. Needing a login is normal; it is not required to show the Key management UI when opened anonymously.
- Distinguish domestic/international sites and different plan entries; do not reuse private URLs containing a user, organization, project, Token or temporary login state.
- Record the official basis and check date of each URL; do not guess an address just to "fill in". If there is no confirmable direct management page, use the official parent entry above and state it honestly.
- The URL stays in the single source of the existing template metadata; the UI reads it and opens it through the platform interface, and does not maintain another brand-address table in a component.
- Also check the display and open behavior on desktop and mobile Web; this round does not extend account login or automatic Key acquisition flows.

## 6. Restore Provider enabled and Unify the Status Light

### 6.1 Field and Write Boundary

- `enabled` belongs to the outer layer of the concrete Provider, at the same level as `providerId` and `providerName`, and is not placed in model config or a nested `config`; it is not the Account Family master switch.
- The user toggle is saved to that concrete Provider's Personal Overlay/outer rules through the existing settings write mechanism; keep the version conflict, refresh and distribution mechanisms, and do not write files directly or add independent storage.
- A Provider without `enabled` set is enabled by default, decided uniformly by the config/parsing layer; UIs must not fall back on their own, and existing Providers must not all be disabled because of the new field.
- Keep the current outer Schema/Overlay semantics, and add no compatibility engineering for erroneous intermediate configs that never shipped.
- Disabling does not delete the Provider, does not clear the Key/address/model config, does not disable models one by one, does not unbind plans, and does not clear any persisted Model Selection.
- Re-enabling keeps each model's original enabled, and the common resolver re-judges execution eligibility.

### 6.2 Single Judgment Source

```text
Provider enabled + config completeness + model executability + Account entitlement / current connection fact
                              |
                       common Resolver
                              |
                   Provider enabled / executable
                              |
            +-----------------+-------------------+
            |                 |                   |
          disabled        enabled+executable    enabled+not executable
           gray               green                  yellow
```

- Ordinary API Key access: keep the existing config-completeness plus at-least-one-enabled-executable-model judgment; do not add a condition that a connection test must succeed before turning green, and do not apply an account entitlement check.
- Account access: keep account execution preconditions such as entitled in the common judgment. The current constraint of the single-connection architecture stays effective; do not use this Todo to implement the Todo101 multi-connection draft.
- The UI only maps the common result to a color, and does not traverse Keys, plan entitlements or model lists again to build a second judgment.
- The account-group dot takes the common result of the concrete Provider of the current connection, and no longer treats the plan menu `statusActive` as execution eligibility.
- Green means config and existing account facts satisfy execution preconditions, and does not guarantee the remote never errors; yellow does not mean a plan is definitely not subscribed, and no concrete failure reason is fabricated.
- Fully check that the new enabled is consistent across the candidate list, Registry publishing, the View of existing selections and the final execution validation; saved selections must not be cleared because of temporary non-executability.

### 6.3 Toggle Display and Execution Boundary

- The toggle sits in the vendor-level area of the Provider outer layer, not mixed into a model toggle.
- An account-group toggle controls only the concrete Provider of the current connection, and lets the user see it controls the current plan; it does not jointly turn off the whole BigModel/Z.ai family.
- Disabling affects later execution eligibility and executable-model publishing; it does not reclaim bound models, interrupt already-running tasks or replace models on its own.
- Gray/yellow/green also provide accurate text or accessibility descriptions; color alone is not enough. Follow DESIGN.md and cover dark/light themes and narrow screens.

## 7. Acceptance and Execution Granularity

- [x] Sync the relevant current specs before implementation; add distinguishing tests first, then change code. Reuse the existing components, Facade and Resolver; build no parallel judgment chain.
- [x] Operation feedback: delete/save success and failure, delete retry identity, manual close on success/failure, multi-model parallel feedback, timer cleanup.
- [x] Navigation ordering: an obvious horizontal drag stays visible, vertical ordering saves, cancel writes nothing, keyboard and touch scrolling do not regress.
- [x] Template links: every existing template has a destination, shown with or without a Key, no link guessing for user-created Providers, and domestic/international addresses correct.
- [x] Provider: combinations of default-enabled, explicitly disabled, incomplete config, no executable model, API Key ready, Account with/without entitlement and non-current account are consistent between the settings page and the common execution result.
- [x] Disable-then-enable loses no Key/model state/saved selection; toggles of the current plan and other plans are isolated; running tasks are not interrupted.
- [x] UI interactions get the corresponding E2E, covering desktop/mobile Web, dark/light themes and Chinese/English. Field changes on the service check the completeness of the existing Host/Worker sync carrier without redoing the sync architecture.
- [x] Accept in meaningful batches such as feedback and drag, template entries, and Provider enable/disable; share typecheck, lint, related unit tests and necessary desktop verification, and do not run a full regression for every small change.
- [x] The whole-batch review has settled the requirements, write boundaries and the Provider/Selection abstraction; parts not verified in a real environment are marked honestly, and "recorded" does not replace done.

## 8. Explicitly Excluded / Deferred

- **Banner clipping**: the user has asked to ignore it for now; it is not a precondition for closing this Todo. The [Pro investigation record](./investigation-provider-feedback-clipping-20260910.md) is still "not reproduced, root cause unconfirmed"; do not touch blur, stacking or clipping styles along the way and claim a fix.
- **Still asked for approval after "full access"**, **has a Coding Plan but the off-peak create button is gray**: the user explicitly ignored them; they are not in this round's investigation or implementation.
- Do not change plan-switching semantics, do not implement coexisting multi-Account Providers, do not clean up real user data, and do not auto-publish or push.
