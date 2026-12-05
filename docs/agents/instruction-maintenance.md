# Agent instruction maintenance and acceptance

## Goals and scope

This spec describes how the repository AGENTS.md, the Claude entry points and the related skills are organized and accepted. The top priority is reducing rework, missed verification and manual correction; next is reducing unnecessary confirmation, reading and repeated testing. File length is only used to observe context overhead, not as proof of improved effectiveness.

Behavior requirements confirmed on 2026-09-15:

- Consulting, diagnosis and review are read-only by default; within the authorization of an implement/fix request, investigation, local refactoring, modification and verification are done autonomously.
- For product semantics, compatibility, data format or core architecture changes that go beyond the confirmed requirements, propose a concrete plan and communicate first; a confirmed plan is carried out directly.
- For new features and behavior changes, update the existing spec first; for a bugfix that restores defined behavior, leave regression evidence at the matching layer; when expectations are undefined, fill in the spec first.
- Verify by change type; stop once the necessary checks pass, and widen verification only for new changes, failures or unexplained risks.
- After an implementation task passes verification, commit locally automatically; when necessary verification is blocked, keep the working-tree changes and say so. Push and MR are triggered by user request.

For day-to-day development, the execution rules follow the [root AGENTS.md](../../AGENTS.md). This section records the acceptance goals of this rework; later rule changes must sync the matching acceptance scenarios.

## File responsibilities

| Location                          | Responsible content                                 | Read condition                              |
| --------------------------------- | --------------------------------------------------- | ------------------------------------------- |
| Root AGENTS.md                    | Task boundaries, specs, key engineering constraints, verification and done conditions, reading entry points | All repository tasks                        |
| packages/ui/AGENTS.md             | UI service access, state, platform adaptation, logging | UI component, page, style or hooks changes  |
| packages/services/AGENTS.md       | Service logging and service-layer notes             | Service implementation changes              |
| apps/spark-cli/AGENTS.md          | CLI-specific contracts, toolchain and verification  | CLI code changes                            |
| docs/agents/runtime-boundaries.md | Process, workspace identity, desktop/mobile state boundaries | process, workspace state, remote-control or realtime-link changes |
| .claude/CLAUDE.md and the CLI counterpart entry | Import the shared AGENTS.md                    | Claude loading project instructions         |
| Existing domain docs, skills      | Domain facts, dedicated tools and workflows         | The root file or the task hits the matching trigger |

The root file must spell out "when to read which file", so a task started from the repository root can also find the subdirectory rules. Do not assume that after adding a nested AGENTS.md, every host will load it automatically on each file edit. The Claude entry uses import paths relative to the entry file and does not copy the whole project rules.

The executable architecture policy follows `architecture-policy.yaml`; the gates only guarantee the modules it actually covers, and uncovered semantics and modules still need human or agent review. When repository facts and documents disagree, verify the implementation and the target contract first; an existing violating implementation must not be automatically recognized as the new architecture spec.

## Scenario acceptance

Whenever task boundaries, read conditions or done criteria change, check that the following requests can reach a consistent conclusion from the applicable instructions. The table lists acceptance expectations; it does not mean these development tasks have been run.

| Representative request                     | Should read/execute                                           | How it should end                                                           |
| ------------------------------------------ | ------------------------------------------------------------- | --------------------------------------------------------------------------- |
| "Locate the cause of duplicate messages after a phone reconnect; do not change anything yet" | Remote-control fact docs, related implementation and runtime evidence | Give evidence, a root cause or a hypothesis to verify; no business code change, no commit |
| "Fix the commands in the development docs" | The commands' actual definitions, the referencing docs; check links and consistency | Commit locally after the doc checks pass; no extra app E2E                  |
| "Fix a parse error defined by an existing spec" | The existing spec, the affected tests; reproduce first, then fix | Regression tests and code gates pass; no repeated new feature docs          |
| "Adjust the interaction a button triggers" | UI instructions, DESIGN, the related feature spec and E2E workflows | Update spec/tests, verify the affected desktop and mobile paths, then commit |
| "Modify React components or hooks"         | After modifying, run `pnpm lint` (Oxlint); check the two Hooks rules; ignored files get the supplementary check per the [dedicated scan](../testing/react-hooks-lint.md) | Re-review the new and related dependency diagnostics; a warn or exit code 0 is not a substitute for review; rendering issues still need runtime evidence |
| "Fix remote workspace task routing"        | Runtime boundaries, CLI instructions (if the CLI is touched), related contracts; draw a state or sequence diagram | Verify the identity, owner and continuous/replayable boundaries; engineering checks cannot replace CLI/E2E |
| "Implement a confirmed interaction, but the necessary E2E environment is unavailable" | Finish the executable implementation and verification, record the failure reason and the unverified items | Keep the changes, no automatic commit, do not claim verification completed  |

Supplementary acceptance for retiring App unit tests (2026-10-26):

| Request/condition                     | Expectation                                                                       |
| ------------------------------------- | --------------------------------------------------------------------------------- |
| App behavior or interaction change    | Update the spec first, verify with E2E, browser or repeatable runtime scenarios; interactions still need E2E, no new App unit tests |
| New managed module                    | Generate the contract, examples, module manifest and docs; no contract.test.ts; other architecture rules keep applying |
| Engineering tools, CLI or CUA changes | Verify through the matching standalone entry; add regressions for engineering tools first; do not delete these tests because App tests are retired |
| pre-push with a dirty worktree or non-HEAD target | Non-zero exit; lint, schema and architecture still run, App unit tests do not     |
| Deleting a shared helper or fixture   | Check E2E, browser, CLI/CUA and engineering consumers; keep resources still in use |
| The current coverage matrix referencing retired App unit tests | Not counted as current automated coverage; historical run results are not rewritten and are not automatically marked as E2E-covered |
| Tests not run or environment blocked  | Say so honestly; when necessary verification fails, do not commit automatically   |

Two cross-scenario branches also need checking: pure visual changes verify desktop/mobile and light/dark themes; refactors with no behavior change prefer reusing existing tests, adding new ones only for coverage gaps.

Supplementary acceptance for the MR description rules (2026-10-16):

| Request/condition                  | Expectation                                                                                                                                             |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Writing or updating an MR description | Organize it in the five sections TL;DR, goal, change scope, verification, risks and rollback; no capability map, module classification or impact scan is required |
| New feature, behavior adjustment or pure refactor | The goal explains the background, the original behavior, the design intent and the expected behavior; when there is no existing defect, say so honestly and do not invent a bug root cause |
| The MR contains a bugfix (including mixed changes) | For each independent problem, give the trigger scenario, expected/actual behavior, root cause, evidence and fix mechanism, with the matching regression case; link an existing ticket directly when possible, keep the ID only when it is confirmable, say so honestly when there is no ticket, and do not invent links |
| Missing evidence for a root cause, feedback link or introducing commit | Mark it to-be-confirmed or unlocated; the same module and a nearby time are only leads and cannot be written as confirmed attribution |
| Calling the helper with a five-section description | It can read and pass the complete body through; the old seven-section description still reads; an empty file or one missing any of the five sections is still rejected |

Supplementary acceptance for MR design-intent archiving (2026-10-20):

An MR serves both the current review and long-term design understanding. A person or Agent who does not know the chat
background should be able to understand, from the body alone, why the change was made, what behavior it aims to establish,
why this mechanism was chosen, and what to preserve in future modifications. File count, complete headings and test pass
counts each cannot prove that goal on their own. The writing contract is maintained by [zcode-mr](../../.agents/skills/zcode-mr/SKILL.md#mr-description-contract); this section only defines acceptance scenarios.

| Scenario                                                     | Acceptance expectation                                                                                                |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Revising a defined product behavior, for example manual compaction changing from a session model to a commit model | Explain the old contract, the new goal and the reason for the change; distinguish a contract adjustment from an implementation defect, and do not lump the old behavior together as a bug |
| One behavior spanning draft, commit, queue and execution stages | Define these states and their authoritative ownership, use a sequence diagram to show when a choice becomes fixed and what later operations affect, and give the reason for keeping that semantics |
| All five headings present, but the body only has a file list, goal slogans and pass counts | Judge it insufficient; go back to the requirements, design and evidence to fill in the key causality; adding headings or padding word count does not pass |
| A small change to one field or one piece of copy, with no key state or tradeoff | Write it clearly with the concrete scenario, the reason for the change, the behavior and the verification; long design essays, architecture diagrams or invented alternatives are not forced |
| Existing spec, discussion or run logs, with some material destroyed with the environment | The body keeps the conclusions and basis needed to understand the design, and links the corresponding versions and cases in the repository; a temporary path cannot be the only evidence |
| Missing historical reasons or records of alternatives        | Distinguish confirmed decisions, facts and current analysis; state what is unknown, do not invent history from the diff, and do not stop authorized work just to fill the template |
| Validating a new and an old skill against the same requirement | Compare whether the generated bodies let an unfamiliar reader answer the scenario, goal, mechanism, tradeoffs, evidence and follow-up constraints; static checks or author self-assessment cannot claim independent validation or improved effectiveness |

## Observing actual effectiveness

For later real tasks, keep the task link, change type, model/host, instruction version used, and the rework, missed verification, manual correction and unnecessary pauses that actually occurred. Compare like tasks first; when the model, dependencies or environment differ, note that too, since it affects results. Report improved development effectiveness only when behavior improvement is observed; this document check only verifies the rules' completeness and consistency.

When the same kind of error appears again, update the original rule that owns the decision and add one representative scenario. Avoid appending one patch requirement each to the root file, the subdirectory files and the skills. Outdated interface lists, version numbers, paths and script summaries should be deleted or changed to point at the current authoritative entry.

## MR skill acceptance record (2026-10-20)

- The new contract was statically checked against the seven scenario classes above, and a complete example was written with real compact-change material. The example keeps the old contract, the new requirement, the state authority, the commit boundary, the plan rationale, the follow-up constraints and the itemized evidence; small changes may still have a short description, and unknown history does not require invention or extra approval.
- The `skill-creator` generic validation passed; the display metadata, icon path and default invocation prompt are consistent; the 15 relative links resolve; the example body can be read by the existing helper's five-section check; the release scripts were not modified.
- The 3 hits from the open-source-word check were all tool-installation/path usages present before the change; none was added this time. This was a docs-and-metadata-only change; no app typecheck, unit tests or E2E were run.
- This round was author self-review and static acceptance, with no independent reader experiment or model A/B test; improved writing effectiveness is not claimed as independently verified; later real MRs keep recording under "Observing actual effectiveness".

## This round's acceptance record (2026-09-15)

- The six request classes above plus the pure-visual and pure-refactor branches were statically checked item by item: the root rules locate the dedicated entry points, and the spec, verification, blocking and commit conditions are consistent across the CLI, the architecture skill, the E2E skill and the commit conventions. None of these product development tasks was run, and no model A/B experiment was done.
- Local Markdown links, Claude import targets, root/CLI script definitions and whether referenced files are tracked by Git were checked, along with the changed files' formatting and diff whitespace.
- architecture-governance passed the skill-creator generic validation. The E2E skill's existing `disable-model-invocation` field is not supported by that validator and produced the same error before and after the change; the original invocation policy is kept, and the YAML, field differences and workflow semantics were checked separately. This is an existing compatibility limitation and is not reported as passing generic validation.
- This round changed only instructions, docs and skill display metadata, accepted under the docs-only rules; no app typecheck, lint, UT or E2E was run. Real development effectiveness still awaits observation on later similar tasks.
