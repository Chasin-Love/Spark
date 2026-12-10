# Maintenance Scope and Principles

## How the Mainstream Scope Is Determined

The coverage target is mainstream vendors and their general-purpose and coding models, prioritizing the latest generation. Maintenance focuses on promptly adding new models and updating default recommendations, not polishing historical models and not copying whole product catalogs.

On 2026-10-15 the following seven principles were confirmed:

1. **Cover mainstream vendors as far as possible, with the latest generation of models first.** Latest flagship, lightweight/fast tier and coding models are all actively included, not only the most expensive or largest-parameter models.
2. **Actively enable new, popular and free models by default.** Not all three are required at once; a Preview name by itself is not a reason to default to off.
3. **Take on the three existing API types wherever possible.** Use `anthropic-messages`, `openai-chat-completions`, `openai-responses`; candidates needing extra protocols, authentication or response/history adaptation are deferred.
4. **No separate blanket Agent qualification review.** Mainstream general-purpose and coding models are maintained per tool-calling scenarios; it is enough to check whether the interface's tool-calling declaration and the existing execution chain can express it. Models that explicitly do not support tool calling, and models for different purposes such as pure image generation, speech and Embedding, do not enter this round's chat/Agent templates. This maintenance expectation does not equal claiming that the actual tool loop of every new model has passed.
5. **A missing API Key does not block inclusion or default enabling.** Confirm the product entry, original ID, protocol and parameters from official material, complete the config and applicable repo checks; record real-API test status separately, to be filled in once a Key is available. Never guess news names directly as API IDs.
6. **Old models keep compatibility, with less maintenance investment.** Old models are not polished one by one; default recommendations gradually shift to the new generation, and only members confirmed unavailable at their entry are deleted. Vendor-original and aggregator entries are confirmed separately, and a catalog gap does not directly mean unavailable.
7. **Additions proceed directly; changes to existing items are listed and discussed first.** Toggling, rule changes and deletion of existing items are given with concrete before/after differences and executed after discussion and confirmation; production and test configs sync from the same source, and the principles update this directory promptly.

"New" in default recommendations is judged by the corresponding vendor and product entry. Official releases, catalogs and interface material are used to confirm actual integration facts; whether users already use it, whether a test Key was obtained and whether there is a separate maintainer are no longer extra qualification gates for adding mainstream models. After a new generation is enabled, the older generation can move to general maintenance and default off, but members are not deleted nor user selections silently migrated for that.

Vendor ordering uses stable brand blocks "Zhipu zone, domestic vendors, overseas originals, aggregator platforms", with products of the same brand contiguous; additions are inserted at their place, and personal instance ordering is not overwritten by releases. For the full rules, zone exceptions and the current order see [Vendor Display Order](./configuration.md#供应商展示顺序). Latest-model priority does not mean frequent reshuffling of vendor brands.

## Authorization Boundary for Additions vs Existing Changes

Confirmed 2026-10-14: **for additions that fit the established scope, existing protocols and verification requirements, maintainers may research directly, add spec/tests, implement and submit an MR, without requesting product approval one by one; to modify or delete existing configuration, first explain the plan to a person and discuss and confirm, then execute.** This authorization does not mean permission to release, make paid calls or change user configuration.

| Action                                                                        | Handling                                                                                                    |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Add a template, a new model member, or a rule that only applies to new identities | Proceed once material and protocol evidence is sufficient; popular, free, latest mainstream models are actively enabled by default, and when a real Key is missing, record pending testing separately, without forcing off |
| Adjust existing model capabilities, thinking values/Map, default on/off, ordering, or modify existing URL, Access or template identity | First list the current state, proposed values, rationale, affected entries/users and compatibility plan; implement after discussion and confirmation |
| Delete, downgrade, disable or replace a model or template                     | Same as above; official retirement notices and catalog gaps are discussion evidence, not automatic execution authorization |
| Add a broad rule that would hit existing models or other entries             | Handle as an existing change; "it is only appending JSON" must not be used to bypass discussion; first compare the old members' resolution results |
| Bump the revision, derive the test config, update inventory and maintenance docs for an addition | A necessary accompaniment of the addition work, may be completed directly; no other config changes may be slipped in |

Discussion is per concrete before/after difference; when the authorization scope is already clear, do not ask again. Research and gap records may continue; unconfirmed existing changes are listed separately as pending discussion and do not block independent additions. The status of a missing Key and whether an addition is already approved are recorded separately.

2026-10-15 supplementary confirmation: **anything needing extra integration adaptation is not taken on for now; vendors, product entries and models that the existing execution chain can directly support may all proceed, without requesting integration approval item by item.** A batch only indicates implementation order; "later" or "on demand" must not be misread as not yet authorized. The judgment unit is still the concrete product entry, model and protocol, not allowing or excluding by brand wholesale.

In the short term only the three existing API types `anthropic-messages`, `openai-chat-completions`, `openai-responses` are used. Adding templates, members, capability fields and parameter mappings in the existing CEL Option Map count as config maintenance; adding a protocol or auth method, dynamic credentials/Header, request encoding, response stream or history conversion, and adding/upgrading an SDK for compatibility all count as extra adaptation, deferred this round. Routine tests, docs, Logo and name maintenance are not protocol adaptation.

Google's native Gemini API is deferred; an official Chat-compatible entry and aggregator entries may also proceed under the addition principles if they can prove the existing execution chain supports them without changes, but must not be described as native protocol support. Paths for Mistral that need response/history block conversion, cloud entries that need auth refresh, and paths that need new session Header wiring are likewise deferred; just record the gap, do not develop adaptation along the way in this round's expansion. An official compatible endpoint does not mean the tool loop has passed; the requirements for material, Key verification and default enabling are unchanged, and existing config is kept as is.

Update this directory in the same round that reaches a conclusion on the new principles: the scope goes in this page, the process syncs to the maintenance workflow, and specific candidates/exceptions update the expansion plan; it must not stay only in chat or MR comments.

## Three Lists

| List       | Meaning                                      | How it enters the config                             |
| ---------- | -------------------------------------------- | ---------------------------------------------------- |
| Maintained | Templates and model members in the current JSON | See [Current State](./current-state.md); does not mean all were tested this round |
| Under observation | New models of mainstream vendors, gaps at existing entries, potential new vendors | Collect evidence, verify, and submit the config MR separately |
| Pending capability design | New protocols, cloud credentials, deployment identity etc. beyond the existing contract | Deferred this round with the gap recorded; confirmed separately later, without bypassing via pseudo-compatible config |

Existing coverage includes Z.AI, BigModel, Kimi, MiniMax, DeepSeek, Qwen, MiMo, OpenAI, Anthropic, xAI, plus OpenRouter and OpenCode Go/Zen. Specific entries and models follow the current state and the JSON.

The extended observation scope includes Google Gemini, Mistral, Tencent TokenHub, Volcano Ark, StepFun, SiliconFlow, and cloud entries such as Azure and AWS Bedrock; this is not a list in which all candidates already meet the integration conditions; items meeting the addition principles above need no item-by-item re-approval. Current evidence, specific models, priorities and unverified conditions are in the [Expansion Plan](./expansion-plan.md). Google's native protocol and Vertex, cloud platform credentials/deployment names and so on are evaluated separately; a compatible API, a native protocol and cloud identity authentication must not be merged into one conclusion.

Cloud entry investigation must first clarify the actual product path, then decide whether it can be expressed with an ordinary template. The following official contracts were checked on 2026-10-14, with real credentials and the execution chain not yet verified; evidence links and candidates are in the expansion plan:

- Azure: the v1 API Key path can use a compatible client, with no dated API version needed; the relationship among resource URL, Deployment and model capabilities must still be verified. Paths needing new Entra identity or automatic refresh adaptation are deferred this round.
- Volcano Ark: the Keys, endpoints and Model / Endpoint IDs of the ordinary API, Coding Plan and Agent Plan are confirmed separately; a plan model cannot be used directly as an ordinary API identity.
- AWS Bedrock: first distinguish the API Key + Responses-compatible path from the IAM / signing path. The former does not automatically require a new protocol; Region, runtime / mantle, Profile ID and permissions still need verification. When capabilities the existing Access lacks, such as credential refresh, are needed, defer this round.
- Gemini/Vertex: verify native and compatible protocols separately; model capabilities, tool encoding, authentication and product entry cannot vouch for each other. The native protocol not yet being integrated does not mean stopping observation of its model changes.

## Maintenance Levels and Default Enabling

Confirmed 2026-10-15: within the scope of mainstream vendors and chat/Agent models, **popular, free and latest are all positive grounds for default enabling, and models fitting existing integration capability are actively enabled**. Not all three conditions are required at once, nor are only the largest models picked. Real-Key test status is recorded independently and is not a uniform precondition for default enabling.

- **Key maintenance**: models that are currently promoted, popular, free or latest and suited to Agent are enabled by default; capability, speed, cost and stability are considered together.
- **General maintenance**: other models still accepted at the official entry and of use are usually default off, allowing user selection.
- **Under observation**: leads where the specific entry, model or whether the existing protocol can integrate has not been confirmed are first recorded. Once material suffices to confirm integration and applicable repo checks pass, they can be enabled by default per the principles above and marked pending testing; only items with just a news name and no integrable product yet stay on the observation list.
- **Old models and leaving maintenance**: old models do not get capabilities and parameters filled in item by item for now; only members confirmed unavailable at their entry are cleaned up. Catalog gaps, or announced deprecation while still usable, are not grounds for deletion; vendor-original and aggregator entries are confirmed separately. Record the deletion reason and the replacement plan.

Default enabling, real testing and config delivery are recorded separately; default enabling does not mean tested or live. Candidates needing extra protocol, authentication or response adaptation stay deferred. The existing default on/off currently has historical differences, see current state; adjustments to existing on/off are still discussed under the authorization boundary above, and one must not claim the JSON has changed just because the principles were updated.

2026-11-04 supplement: real API regression currently prioritizes Providers at the front of actual traffic, with scope following the traffic information from maintainers and this round's list; the remaining entries complete static checks and are explicitly marked pending testing. Verification resource priority does not shrink the model maintenance scope nor change the default enabling principles above. For execution requirements see [Real Verification Priority](./validation.md#真实验证的优先级).

Default on/off is written in `templateModelRules`, not inferred from UI names. Template members, default on/off and capability rules are reviewed separately. Moving from key to general maintenance is not deletion; template removal is also not deletion of user-defined models or historical selections.

## Product Entries and Protocols

- If the endpoints or credentials of the ordinary API, Coding Plan and Token Plan differ, templates are distinguished by product entry. Regions are split only when the actual config/product requirements differ and the existing template cannot express it clearly.
- Follow the established principle: official templates prefer Anthropic Messages, which the official side explicitly supports and the existing execution chain can express; when unsupported, use another existing protocol that entry supports, with test status recorded separately. This does not require migrating existing Responses/Chat templates.
- A template has only one `api.type`. When different models on the same site need different protocols, split templates the existing way; incompatible models must not be put in one template with the Runtime guessing the protocol.
- `templateId` is stable, and the instance `providerId` is independent. Modifying a template should not rename user instances, overwrite user addresses or rewrite saved selections.
- Capabilities follow official models and protocols; the capabilities of all same-model models must not be lowered for a lagging third-party proxy. Known site differences go in Site rules; a user's own proxy limits are expressed by exact personal overrides.

## Aggregators

OpenRouter's target scope is the intersection of "upstream models already maintained" and "models that entry actually provides and are usable". Do not copy the whole dynamic catalog, nor cover only a few brands; each included upstream brand should have suitable key models, and the rest are chosen by maintenance level.

OpenCode Go and Zen are different product catalogs; verify model permissions, endpoints and protocols separately. The existing three-protocol templates should continue to be maintained separately; IDs or entitlements returned by Zen must not be used as evidence for Go. When other aggregators are integrated, clarify the scope anew; one vendor's catalog structure must not be copied wholesale.

Aggregator model IDs are stored verbatim, including vendor prefixes, case and suffixes with actual routing meaning. Prefixes must not be stripped uniformly at runtime. Batch, image generation, Embedding, TTS, dedicated completion and the like must not be added to the current chat/Agent templates merely because they appear in the Models API; the corresponding product execution capability is required.

## Removal and Compatibility

First check official retirement/alias routing changes, then distinguish four actions: removing a member, turning off default enabling, deleting a capability rule, and migrating identity. A general rule may still serve other templates or user-defined models; an exact rule detached from static members may also apply to a personally added same-ID model, so it must not be deleted by a mere set difference.

Confirmed 2026-10-26 in the MiniMax release maintenance: **stopping new users, grace for existing users, full shutdown and old-name forwarding are four states.** An old model that has stopped accepting new users can be default off after discussion; within the existing-user grace it is not deleted as unavailable; while the old name still forwards, keep it as a compatibility member, add the release name independently and enable it by default, and the old alias's default off is likewise confirmed first. When the official same-page dates conflict with the status table, record that explicitly and do not pick the favorable wording to delete early; vendor-original and aggregator entries are judged separately. For the specific confirmed list see the [M3.1 Flash spec](./minimax-m31-flash.md).

When a saved model or thinking tier becomes invalid, handle it via the existing selection validation, without silently replacing it with a new model or the highest tier. Any automatic migration needs an independent, explicit product decision and regression evidence.
