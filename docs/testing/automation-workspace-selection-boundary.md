# Scheduled Task Workspace Selection Boundary

## Feature/change summary

A manually created scheduled task must bind to a real project. `AutomationEditView` may reuse the ordinary conversation draft's workspace menu, but must not inherit the "switch to a non-project workspace" entry. This fix only settles the caller capability boundary; it does not change workspace, session, stream, queue or the remote protocol.

## Clarification log

| Question                                        | User confirmed   | Fixed boundary                                  |
| ----------------------------------------------- | ---------------- | ----------------------------------------------- |
| Should the `X` in the screenshot hide globally, or only for scheduled tasks? | Only for scheduled tasks | Ordinary conversations keep the original hover/focus swap interaction |
| May the scheduled-task dropdown allow "work outside a project"? | Not allowed | Scheduled tasks cannot enter the conversation backing workspace |
| Do other entries follow the change? | Other places stay normal | Ordinary conversations keep showing `X` and the menu item |

## Domain scope and state owners

| Domain                                | State owner                                                   | This round's handling                                        |
| ------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------ |
| UI shell / workspace selector         | `ChatEmptyWorkspacePreviewMenu` props + renderer render state | Add the full conversation-workspace selection capability guard |
| Automation form                       | `AutomationEditView`                                          | Explicitly disable that capability                           |
| Conversation workspace                | `WorkspaceShellLayout` + tab purpose                          | Keep enabled by default; target switching logic unchanged    |
| Host / Agent / protocol / persistence | Existing workspace/session authority                          | Unchanged; entry disabling happens before renderer UI admission |

## State and event sequence

```text
ordinary draft                         manual automation form
      |                                         |
      | capability = enabled                    | capability = disabled
      v                                         v
hover/focus project chip                 hover/focus project chip
      |                                         |
      +-> project icon fades                    +-> project icon remains
      +-> detach X appears                      +-> no detach X
      +-> menu has work-outside-project         +-> menu omits work-outside-project
```

## Candidate combinations and pruning

| Candidate | Surface              | Capability     | Expected result                                            | Status                  |
| --------- | -------------------- | -------------- | ---------------------------------------------------------- | ----------------------- |
| AWS01     | Plain project draft  | enabled        | Both `X` and "work outside a project" usable; project icon fades on hover/focus | accepted                |
| AWS02     | Manually created scheduled task | disabled       | Neither `X` nor "work outside a project" exists; project icon always shown | accepted                |
| AWS03     | Scheduled task editing an existing task | workspace locked | Keeps using the disabled button, never enters the reused menu | pruned: existing edit guard |

Theme, locale and OS do not change whether the entry exists; that is covered by the shared class/i18n contract, with no cartesian product. The scheduled-task selector already closed remote entries, so it does not combine with SSH/WSL/Docker, `workspaceIdentity` or mobile replayable recovery. Ordinary conversations' remote identity isolation stays covered by CWP07/CWP08.

## Accepted cases and evidence

| Case          | Setup                       | Action                     | Assertions                                        | Evidence                                                     | E2E status                                       |
| ------------- | --------------------------- | -------------------------- | ------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------ |
| CWP11 / AWS01 | Plain project draft         | hover/focus chip, open menu | Icon-fade class present; detach and menu item present | focused render test + DOM contract                           | partial-unit                                     |
| CWP11 / AWS02 | Manually-created scheduled-task capability | hover/focus chip, open menu | Icon-fade class absent; detach and menu item absent | focused render test + `AutomationEditView` capability wiring | partial-unit; desktop GUI representative missing |

## E2E handoff

The later desktop GUI representative case only needs to open "scheduled tasks → manual create" and check the workspace chip and expanded menu; that path sends no prompt, so the provider request policy should be declared `none`. No provider fixture, remote workspace or SSE timing is needed.
