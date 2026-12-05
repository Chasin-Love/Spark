# Ongoing Maintenance Workflow

## Responsibilities and Status

Each piece of work has explicit roles, with no personal names pinned in docs: the maintainer owns materials, config and the MR; the product owner discusses and confirms adjustments to existing config, deletions and options beyond current capabilities; the verification collaborator provides accounts/Keys and budget; the code reviewer checks rules and compatibility; the release owner records version or dynamic-config delivery. One person may hold several roles, but actual results are recorded per role.

```mermaid
flowchart LR
    A[news/announcement/feedback lead] --> B[verify official entry and model]
    B --> C[classify by settled principles: new additions proceed directly / existing changes discussed first]
    C --> D[spec and tests first]
    D --> E[formal config and derived test config]
    E --> F[static and applicable repo checks]
    F --> G[MR review and merge]
    G --> H[version or dynamic-config delivery]
    H --> I[confirm adoption and follow-up observation]
    E --> J[real API verification: when a Key is missing, list as a separate manual item]
    J --> K[record pass/fail/not-run, feed back to config maintenance]
```

Default enablement follows the maintenance principles of popular, free, latest etc.; real API verification is tracked separately, and a missing Key does not block default-enabling a model that fits the scope and existing integration capabilities, nor submitting its config MR. Known protocol incompatibilities are still deferred.

Real calls prioritize the higher-traffic Providers within the traffic scope the maintainer provides; other entries prepare an independent to-execute list and are not automatically included in billed regression. Each round records the actual scope, untested items and reasons; config completion and real verification completion are delivered separately, see [verification priority](./validation.md#真实验证的优先级).

These are maintenance phases and do not replace a work item's `Status:`. This directory creates no automated news monitoring or go-live tasks.

Maintenance items use local Markdown, no remote Issues are created. An existing complete spec can serve as the work item directly, without copying its body; new maintenance specs and research records for this domain live in this directory, keeping explicit dates, goals, acceptance and the status table below. If a standalone Issue is needed, its repo location is `docs/issues/<feature-slug>/<NN>-<slug>.md`, recording only status and references to this directory's specs, while the maintenance background and requirements stay complete in this directory.

| `Status:`         | Applicable when                                             |
| ----------------- | ---------------------------------------------------------- |
| `needs-triage`    | the lead is not classified yet, scope to be judged          |
| `needs-info`      | official facts, reproduction or other necessary info missing |
| `ready-for-human` | waiting on a manual account, Key, budget or product ruling  |
| `ready-for-agent` | goals and acceptance are clear, ready to implement          |
| `in-progress`     | work has started                                            |
| `done`            | the item's declared acceptance is complete; a task that only finished the config MR still lists its undelivered status separately |
| `wontfix`         | decided not to integrate or handle, with the reason recorded |

Write `Status:` under the file title, link dependencies locally, and append `## Comments` for necessary discussion. Issue status and the delivery status of MR, version and dynamic config are recorded separately; `done` cannot substitute for production-adoption evidence.

## One Config Change

1. Branch from the latest staging, record the baseline commit, run `node scripts/check-workspace-freshness.mjs`. First check this directory's current state, research records and maintenance items to avoid filing duplicate work for the same provider.
2. Collect the exact entry, protocol, original IDs, capabilities, tiers, parameter mappings, region/plan and retirement evidence. Prioritize the latest flagship generation, light/fast tiers and coding models, with no separate Agent-eligibility review; items that clearly do not support tool calls or need extra adaptation are deferred. Classify per [the authorization boundary for new vs existing changes](./scope.md#新增与既有变更的授权边界): in-scope new additions proceed directly; any existing-config adjustment, downgrade or removal first gets a concrete before/after diff and discussion confirmation.
   New templates first determine the brand block, product, region and protocol position per the [provider display order](./configuration.md#供应商展示顺序); uniformly appending at the end is forbidden. Template moves must list the before/after order, verify personal-instance ordering is unaffected, and sync formal/test config, inventory and ordering tests.

3. Update the corresponding spec or maintenance spec in this directory with the target behavior, rationale, non-goals and acceptance; write the tests that express the goals and preserved boundaries first. New templates cover inheritance and instance identity; rule changes cover ordering, adjacent models not being mis-hit, and the final request.
4. Modify the formal JSON with a new content revision; new brands get Logo/localization as needed. Run `pnpm provider:config:sync-test` and bring the test JSON into Git too. Only change the generator when the address-conversion contract changes.
5. Do the [verification](./validation.md), distinguishing formal/test config, plain/plan Keys, the three protocols and different entries. UI changes get E2E per repo requirements; testing only JSON strings is not enough.
6. Update the [current state](./current-state.md) and this item's evidence; reconcile members, default enablement, resolved capabilities, exact rules and known exceptions. Review for unintended personal-overlay writes, request-budget changes or changes to other templates.
7. After the applicable checks and diff self-review, commit a Conventional Commit and create an MR targeting staging per [MR content and operations](./delivery.md). An MR lacking real-test evidence is explicitly marked pending verification, not claimed release-ready.
8. After merge, an authorized publisher executes per the [delivery spec](./delivery.md), recording the actual package or dynamic-config adoption result; an MR merge is not evidence of production completion for maintenance work.

## Minimum Record per Work Item

Maintenance background, decisions and acceptance records go into this directory's corresponding spec, maintenance spec or dated research; a standalone Issue only links the task and does not store a second copy of the spec body:

| Field      | Required content                                                              |
| ---------- | ----------------------------------------------------------------------------- |
| identity & status | templateId / original modelId / protocol; maintenance phase and Issue Status                      |
| scope decision | add/adjust/retire; key/general maintenance; the confirmed principle applicable to an addition, or the manual confirmation record for an existing change |
| sources    | official links, publish date, effective date, check date; conflicts or unknowns |
| config diff | members, enabled, capabilities, Map, URL, Access, formal/test conversion     |
| human collaboration | which account/Key is missing, region/plan, required permissions, budget and secure delivery method; no Secrets recorded |
| verification | baseline commit/revision, config hash, cases, actual request protocol, results and uncovered items |
| Git        | commit, MR, target branch, review conclusion and follow-up tasks              |
| delivery   | planned method, compatible clients, final file hash, actual version/dynamic revision and adoption result |
| follow-up  | owner role, next re-review trigger, retirement date or unblocking condition   |

## Scope Expansion and Cleanup

Monthly, re-review whether key/general models still fit needs, whether manual-pending items have been unattended long, whether the aggregate catalog misses maintained upstreams, and whether official retirements and aliases changed. Scope expansion reviews evidence and maintenance resources against confirmed principles, without re-asking authorization item by item; candidates beyond existing protocol capabilities are deferred. Popular, free, latest mainstream models are actively default-enabled; ordinary older models stay selectable, not all enabled just to complete a version set. Missing Keys are recorded individually, not replaced by a blanket default-off in place of ongoing verification.

Invalid template members are handled by real entry evidence first; capability rules and exact rules get a separate use lookup. Deleting a template requires checking existing instances' template references, user custom URLs, saved model selections and necessary migrations. Restoring defaults, disabling a model, removing a member and removing a template are different actions and cannot be replaced by one mass deletion.

## Documentation Sync

This directory fully carries the domain concepts, contracts, rationale, acceptance and current inventory needed for template maintenance. New rules must be explained clearly in this directory; "see other design/todo" cannot substitute for the body; code is used to verify implementation, official materials to trace external facts. Historical investigations keep their point-in-time evidence. Entries outside this directory and AUF may reference it; no second copy of the current spec or an executable model catalog is maintained.

Once a new principle or exception is confirmed, immediately update the corresponding body and affected workflows in this directory, without waiting for the next config MR. Every config MR must check formal/test same-source, current inventory, research status and old-entry navigation. When only tidying docs, do not also fix config, bump a revision, or write discovered problems down as already solved.
