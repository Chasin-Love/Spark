# Remote Connection Interaction and Visual Experience Optimization

Status: in-progress

2026-10-10 summary: 12 implementation sub-tickets are done; ssh-agent/default key evaluation remains ready-for-human,
not auto-scheduled or implemented. The parent ticket keeps the original problem scope and open items, and does not copy the status tables, error tables or flows of the formal specs.

2026-10-12 added [15 — Project Creation Separated from Remote Connection Management](15-project-device-selection-and-connection-management.md),
Status ready-for-agent. That ticket is the confirmed interaction target of the next round and not yet implemented; the scope description below keeps the original contract of batches 02–14,
and 15's replacement scope for entries, post-connection destination and draft return follows its own body.

## Problem and Current Specs

The original problems: connection errors hard to understand, inconsistent states, an overlong first-connection path, missing content and recovery entry after a disconnect, and scattered device management and visual rules.
Current facts are maintained in these files:

- [Connection UX](../../architecture/remote-device-connection-ux-spec.md): five states, errors, three-screen wizard, device cards, logs, install preview, updates and accessibility.
- [Project Navigation](../../remote/project-first-remote-navigation-spec.md): flat projects, kept directory intent, in-place reconnect, navigation restore and historical-data boundary.
- [R3 Main Spec](../../architecture/r3-source-server-remote-architecture.md): identity, Host/Source authority, versioning and migration.
- [Design Guidelines](../../../DESIGN.md): theme, semantic colors and component scale.

### Scope and Boundaries

- **Scoped to interaction flows**, with no changes to the domain model, connection state machine or task protocol semantics; only the contract extensions explicitly listed below are allowed.
  - The three-layer model of `sourceServerId`, Connection Profile and workspace identity is unchanged.
  - The navigation contract of "flat projects + choose directory after connecting" is unchanged.
- **Allowed contract changes are limited to these five** (items 4 and 5 confirmed by the user on 2026-09-29, serving [11 — Connecting and Directory Screens](./11-connecting-and-directory-screens.md)):
  1. Extending the connection error-code set.
  2. The service layer gains "read the most recent operation log of a device".
  3. Dedup records of update prompts become persistent. This is a UI-local preference and does not touch the protocol.
  4. The management snapshot provides a read-only install preview: release version, actual remote install path and package size. Package size does not masquerade as unpacked footprint.
  5. Provide a read-only remote running-task list: an activity projection along the existing task owner, delivered through `running-tasks --json` and the management snapshot to the force-update confirmation UI; a legacy remote without this capability clearly shows the list as unavailable.
  - Items 4 and 5 do not change task running, the connection state machine, the persisted `status.json` format, workspace identity isolation or the desktop `continuous` / mobile `replayable` recovery semantics.
- **Progress-log narrowing and redaction** is a behavior fix on the main-process and host side, adding no contract.
- **ssh-agent and default keys are not committed for now.** Supporting IdentityFile/IdentityAgent in config, default `~/.ssh/id_*` and ssh-agent (the OpenSSH agent pipe or Pageant on Windows) needs a separate evaluation of service-layer work and cross-platform differences; the evaluation goes to the user for a scheduling decision.
- **Desktop only.** Mobile Web `/remote` is not adjusted, only regression-tested to guarantee no regression.
- **Affects only desktop recovery.** Changes touching recovery timing act only on desktop `continuous` recovery; the mobile `replayable` recovery boundary is unchanged.

## Sub-tasks and Evidence

| Sub-task | Recorded status |
| ------------------------------------------------------------------------------------------- | --------------- |
| [02 — Connection Log and Error Contract](02-connection-log-and-error-contract.md) | done |
| [03 — Remote Connection Presentation Model, 5 States and Glossary](03-presentation-model-states-and-glossary.md) | done |
| [04 — Wizard Stop-Bleeding and Flow Controller Extraction](04-wizard-p0-fixes-and-flow-controller.md) | done |
| [05 — Settings Safeguards, Edit Connection and Scope Labeling](05-settings-safeguards-edit-and-scope.md) | done |
| [06 — Interaction Prototype and Review](06-interaction-prototype-review.md) | done |
| [07 — ssh-agent and Default Key Evaluation](07-ssh-agent-default-key-evaluation.md) | ready-for-human |
| [08 — Disconnect Experience and In-Place Reconnect](08-disconnect-experience-and-in-place-reconnect.md) | done |
| [09 — Back to Where You Were After Reconnect or Restart](09-restore-after-reconnect-and-restart.md) | done |
| [10 — Three-Screen Wizard: Skeleton, Unified Selection Screen and Collapsed Progress Row](10-three-screen-wizard-and-selection.md) | done |
| [11 — Connecting Screen and Directory Screen Rework](11-connecting-and-directory-screens.md) | done |
| [12 — Sidebar, Session Header and Menus](12-sidebar-header-and-menus.md) | done |
| [13 — Settings Device Cards, Unfinished Connections and Update Prompts](13-settings-device-cards-and-updates.md) | done |
| [14 — Visual Polish and Accessibility](14-visual-polish-and-accessibility.md) | done |
| [15 — Project Creation Separated from Remote Connection Management](15-project-device-selection-and-connection-management.md) | ready-for-agent |
| [27 — New Connection Form Layout and Colors](27-new-connection-form-polish.md) | done |

Each sub-ticket keeps its root cause, corresponding spec and runtime evidence. done does not mean formal/CI admission;
the [case catalog](../../conversation-session-case-catalog.md) defines the scenarios,
and the [coverage matrix](../../testing/conversation-session-e2e-coverage-matrix.md) registers test files, pending states and evidence.

## Out of Scope

- **Remote presentation and interaction adjustments of mobile Web `/remote`**, including the device-name distortion of R3-ISSUE-017. This round only guarantees no regression.
- **Filtering or grouping when devices and projects are very large (20+).** Navigation stays flat.
- **Idle-timeout disconnect when a device is online but has no project open.** This would change the connection state machine.
- **Unifying the scope ownership of settings-page sections**, for example subagents fixed to the local machine. This round only adds explicit labeling.
- **Verifying the real behavior of hooks in remote scope.**
- **Offline message queueing and auto-reconnect on send.**
- **Domain model, state machine and protocol changes beyond the five contract changes listed above.**
- **ssh-agent and default key support.** Needs a separate evaluation, then the user decides scheduling.
- The first five items above are registered in the open-issues doc as follow-up topics.

## Open Items and Historical Basis

- The prototype review is recorded in sub-ticket 06; the ssh-agent evaluation keeps the user decision gate in sub-ticket 07.
- Out-of-scope topics live in [R3-ISSUE-017/025–028](../../architecture/r3-source-server-remote-open-issues.md#连接体验后续议题rdux-范围外). Unfinished items are not hidden in historical body text.
- The original walkthrough inferences about too-old local update direction, duplicate update notifications and recovery progress must not masquerade as runtime evidence; later coverage follows the corresponding sub-tickets and the matrix.
- Whether diagnostic logs as a whole need further redaction still needs independent evaluation; the contract of this round covers only the user-visible connection log and feedback attachments.
- The original walkthrough baseline is `e185847b58`, with the temporary screenshot directory `/tmp/forge-remote-ux-walkthrough/`; not guaranteed usable on other machines.
- The full problem list, user stories, original screenshot names and decision process are kept in the pre-cleanup commit, no longer serving as a second current spec:

```bash
git show a17a875588b8d66c2bee49236292e174df651363:docs/issues/remote-connection-ux/01-remote-connection-ux-optimization.md
```
