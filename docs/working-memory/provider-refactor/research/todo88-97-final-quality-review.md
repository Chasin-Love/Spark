# Todo88-97: Review of recent implementations and abstractions

> 2026-09-09 follow-up correction: the "three pending decisions" in this document were recorded at the time. 95C's incompatibility with the not-yet-shipped Personal config has been decided and awaits implementation; 96 explicit Subagent was finished by Todo99; 97 Wiki migration boundary still needs closing. Remaining verification/failures advance only in [Todo102](../steps/todo-102-verification-debt-closeout.md); old Todos are not re-suspended.

2026-09-08 UTC. The review targets the Provider/Selection Todo commits from September 7-8 Beijing time and this round's 94-97 implementations; later staging is not folded in, and unrelated CUA/MCP/message-bubble restore commits are not passed off as line-reviewed here. Commit history is located via `git log --first-parent`, and current results are checked against the contract chain, rather than treating a commit's existence as approval.

## Conclusion and explicit findings

This round has verifiable implementations, but not every Todo can be written off as done. Three substantive boundaries await decisions; this round's second review also found its own over-compatibilities and serialization omissions, which were reproduced first and then corrected.

| Problem | Source / handling | Evidence |
| --- | --- | --- |
| Registry validation failure on session resume dropped the original intent | Todo88/96 chain; 96 now returns the original intent and Runtime only binds the effective selection | Real SQLite, App/Protocol continuous/replayable regressions |
| Bot legacy string migration relied on candidates, and remote menu failure borrowed another Workspace's cache | 96 removed the candidate gate and cross-target cache; the new-version file stays authoritative | Bot full group and same-path different-identity tests |
| Subagent full-profile in-memory ID swap, and plain JSON reader reading back the old map | 97 migration writes to disk first and the official reader is single-source; only user Markdown is auto-written | File integration, Host/Agent init, Pro I20 |
| Session plain entry codec carried the old thoughtLevel | 97 moved it to a one-way SQLite import of the truly published format, without deleting history display | codec and migration, 23 cases |
| New Wiki modelSelection / new builtin JSON map still converted builtin IDs | This round's 96/97 over-compatibility, corrected in second review. The staging published formats are generationModel and the old dual map respectively; new fields are no longer converted | Fixed after two negative red lights; the Wiki read-time write decision is unchanged |
| Serialization ambiguity when a Markdown Provider ID starts with custom: | 97 second review added cases, solved with the existing encoding without inventing a new format | custom: / separator / model-name round-trip tests |
| Two unused variables/imports left after Wiki budget removal | 94 second review cleaned them up without touching other existing lint issues | lint warnings down from 41 to 39; final command results in the execution record |

## Review by Todo / commit

| Group | Main commits | Checked contracts and quality conclusions |
| --- | --- | --- |
| 88 data migration, capability, accounts | `2cd7434ddb` and follow-up patches | Does not treat the old backend spark as a Provider; a missing org connection is still filled through OAuth unique matching, the network stays outside the write queue, and the commit re-checked intent. The Selection offline migration does not delete this real connection migration. Capability/unknown-model fallback is covered by Provider resolution tests. The historical 83/88 terms were replaced by later decisions, so the old auto plan-switch or permanent Markdown in-memory compatibility cannot be restored as-is |
| 89 settings write | `c3e5fb37c2` | Facade trusted member snapshot → ConfigService transaction; add/reorder may create a sparse Provider Overlay, while edit/enable-disable only touch exact model fields. Dynamically inherited members do not become personal members and cannot be renamed/deleted. A version conflict keeps the draft, and headers/unedited fields are not lost; narrow enable-disable keeps the smart mode marker |
| 90/92 smart config | `14986fd36e`, `d645a7582a` | Add/edit share a draft; fixed mode does not re-query recommendations by ID and completeness is verified by the UI and write layer; re-enabling only resets the current draft and keeps enabled. A→B→A/switching Provider/disabling the mode discards old replies; a failed save keeps the input. Scoped borders and bilingual copy are reused, with no global control style changes |
| 91 Probe | `b6c0f7373a` | Two exact whitelist entries, system/user; the official Model streaming call was verified with offline requests across three Adapters. No Start entitlement probe shortcut, no plain-conversation Prompt replacement, and no real account was used to probe the gateway |
| 93 invalidation manual switch | `b088da8799`, `7cd5f57462` | The root observer decides definite state transitions by account/full connection key and generation; first read/unknown/manually-not-enabled never auto-switch. Suggested target fixed, click re-validates, writes are conditional; a failed refresh after a successful write does not falsely report unsaved. There is no second entitlement source or Session batch write-back |
| 87/96 effective selection | `cd6c4ff87c`, `ac00daec9c`, `e401dbcbb4`, `f0047c4430`, `a3517b732f`, `dd38abe9fb` | Migration separates original intent from the runtime effective result; getView returns per target Host and input, and a target switch immediately isolates old replies. Composer submit acceptance, task first dispatch, Wiki generation and Bot each keep their own commit boundaries; frozen values mid-run are not re-resolved. The explicit Subagent target is clear but the Host fact protocol is still missing, so full entry closure cannot be claimed |
| 94 Wiki Limit | `a56dc32c26` | No more separate output budget, body-halving or budget-increase rescue; the request uses the target model Limit as-is, and plain retry/timeout/truncation failures are kept. It does not add another default budget to Factory |
| 95 Map | `9b0f11e996` | The dedicated Map only beautifies: all legal value outputs and omitted/null/existing-body equivalences; only the API fallback behavior was strengthened. Unknown-field tolerance is a user-accepted compatibility assumption, not verification across all providers. Renaming the off level, item C, is unfinished |
| 97 legacy fields and global audit | `0c32ba2b59` and second-review patches | User directory migrates in place, no intermediate-state compatibility, old fields are import-only; projects/plugins are not written. The JSON internal format does not regress with Markdown; the full storage table separately records exceptions and the actual publish basis |

## Verification scope

- Root expanded group: 61 files/900 cases; Agent: 17 files/201 cases; settings/account supplement: 29 files/420 cases; connection migration/selection supplement: 6 files/62 cases. Groups overlap and are not added up to fake an independent case total.
- The second-review small patch: shared/services 13 files/184 cases passed. Root typecheck/lint and Agent bootstrap typecheck pass; the Pro final combined regression result keeps going into the overall record.
- Pro `desktop-e2e-20260908173912732-p98589-498cb410db57162d`: 4 Start claim items, 7 settings polish items, 1 smart config item, 1 write-recovery item, 13 passed in total; the 1 real-remote item is a skip, not a pass. Todo97's two SE/I20 rounds each passed 4 items.
- Pending E2E only ran and recorded evidence, with no batch promotion without human review. All Pro verification used isolated directories/test data/local mocks, touched no colleague data and called no real model accounts.
- No claim of covering physical phones, real SSH failures, Windows, or all vendor requests. Web package deployment is still handled by the user; novel has been restored and is not reopened.

## Still needs a second decision

1. **95C**: unifying the off-level name affects Personal configs that only override the Map. The old expression checked off, and the new value disabled could turn into enabled. A/B are done; C cannot be solved by a global string replace of custom Maps.
2. **96 explicit Subagent**: a standalone Agent has no Host current-account facts; it needs a strict protocol port delegating resolution to its owning Host, or an explicit decision to keep the old validation. A half feature that only follows the settings page is not acceptable.
3. **97 Wiki**: the earlier decision was read without writing to disk, while 97 requires a one-time global write-through migration; it must be decided whether the first read writes to disk or Wiki is an explicit exception. Its new field not reading back old values was fixed separately and does not conflict with this choice.

Small blockers have been separated from independent work; these three touch existing semantics/protocol authority and are not self-decided just because "progress is possible". The goal is still unfinished.
