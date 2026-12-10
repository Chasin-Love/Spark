# Sidebar Purpose Section Order

## Current interaction revision (2026-09-15)

This section replaces the "dedicated handle" convention of the historical design below. The current ProjectSidebar shares PurposeSections and WorkspacePurposeSection:

- 「项目」 (Projects) and 「任务」 (Tasks) drag directly from the title text or the title's empty area; the six-dot button on the right is deleted. Clicking still only collapses the current section; the create button on the right is independent and activates neither dragging nor collapsing.
- Reuse the project ordering's PointerSensor (activates after 6px of movement) and KeyboardSensor; with the title focused, Space starts, arrow keys move, Space commits, Escape cancels. The title is draggable by touch, and the content area keeps scrolling.
- Derive the single target insertion line from the same useSortable active / over / index: before the target when moving up, after it when moving down, with the whole expanded content moving along. The line uses the project ordering's 2px icon-blue and 8px hollow circle; it takes no layout space, intercepts no pointer, and clears on release/cancel.
- Section movement is constrained to the vertical axis; the sidebar list explicitly forbids horizontal scrolling and keeps vertical scrolling. Dragging past the sidebar's right edge must not widen the scroll container or produce a horizontal scrollbar.
- The only committed order remains the renderer-local sectionOrder; no preference is written without a valid swap. Collapse values and task/project content do not change with ordering, and no persistence or timers are added.

```text
Title Pointer / Touch / Keyboard → dnd-kit active / over (vertical axis) → target-edge blue line
                                                           ├─ commit → original sectionOrder preference
                                                           └─ cancel → clear transient state
Title click → original collapse preference; right-side action → original create callback
```

The shared UI serves both desktop and Web; it only constrains sidebar presentation, without changing Host/CLI, workspaceIdentity, desktop continuous, or mobile replayable. The 390px desktop verification stands for narrow layouts, not real mobile shared-host verification.

Acceptance: CWP02 updated its title-trigger assertions; the supplementary pending interaction regressions cover up/down ordering, expand/collapse, click/create isolation, keyboard cancel/commit, reload persistence, the blue line in light and dark themes and narrow screens, and dragging right without horizontal overflow. No model requests.

### This verification

- Dev app CDP: before the fix, dragging right stretched the sidebar from 409px to 1060px; after the fix, the same gesture has 0 horizontal displacement, the content width equals the visible width (264px), the blue line appears, and Escape clears it.
- Electron pending run `desktop-e2e-20260915121039329-p28373-70b1989f9323c47a`: 4/4 passed, with the 1200px dark and 390px light screenshots checked; covering title pointer/keyboard ordering, cancel/commit, reload, collapse and action isolation, light/dark themes, and no horizontal overflow.
- The original CWP02 formal run `desktop-e2e-20260915121257994-p30885-947e07257bcefaa2`: 1/1 passed. Both fixture checks pass, and the new cases stay pending.
- 18 related unit tests, root typecheck, desktop typecheck:e2e, lint (47 existing warnings / 0 errors), format, and HEAD incremental architecture checks pass. The default full-branch architecture check still has the pre-start `resolveConversationWorkspaceTarget.ts` unmanaged-new-file.
- Real mobile shared-host, touchscreen hardware, and Windows/Linux GUI were not run; this change only alters shared sidebar interaction and layout, not communication or task data.

## Feature Summary

| Field                 | Value                                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Change                | The "项目 / 任务" (Projects / Tasks) second-level sections in `Project + By project` support drag-to-reorder with the user order persisted; devices share the order, but each device expands/collapses independently |
| User-visible surfaces | Desktop and shared Web workspace sidebar; the shared task-purpose label synchronously shows as "任务 / Tasks"                                     |
| Existing docs         | `docs/ui/sidebar-task-view-switcher.md`、`docs/superpowers/specs/2026-07-10-non-project-conversation-workspace-design.md` |
| State owner           | Renderer-local `zcode-sidebar-purpose-section-preferences`                                                                |
| Out of scope          | mobile `/remote` drag layout, cross-window realtime sync, Host/Agent/protocol state, other "对话" (Conversations) copy                        |

The internal `workspacePurpose=conversation` semantics stay unchanged; the shared task-purpose section/workspace label and the desktop sidebar empty-state and create-entry copy are changed from
"对话 / Conversations" to "任务 / Tasks". Mobile `/remote` may reuse the new label but gets no drag entry.

## Clarification Log

| Round | Question                                                                    | User answer      | Boundary fixed                                                                                        |
| ----- | --------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------- |
| 1     | whether ordering persists, drag entry, input methods, multi-device scope, sync scope, whether empty/collapsed sections can drag | recommended plan | renderer-local persistence; dedicated handle; mouse/touch/keyboard; Desktop/shared Web; no realtime cross-window sync; whole section always draggable |
| 2     | whether to also adjust the section copy                                     | "对话" (Conversations) changed to "任务" (Tasks) | only adjust copy related to this sidebar section, without changing the conversation product/protocol semantics |

## State And Sync Boundary

```text
pointer / touch / keyboard drag handle
  -> reorder [projects, conversations]
  -> update current renderer immediately
  -> apply the same order inside every visible device group
  -> persist sectionOrder to localStorage
  -> restore on the next renderer mount

  -X-> Host / Agent / task snapshot / protocol
  -X-> mobile web-remote-replayable
  -X-> live broadcast to another open window
```

Expansion state follows "device x section" and does not change with reordering or clicks on other devices; only when the device level is not shown does the top-level compatibility preference keep applying:

```text
local           -> projects / conversations
server:<id>     -> projects / conversations
pending:<route> -> projects / conversations

click server:A / projects
  -> only updates server:A / projects
  -X-> local / projects
  -X-> server:B / projects
```

## Domain Scope And Dimensions

| Dimension          | Values                                     | Decision                                                                |
| ------------------ | ------------------------------------------ | ----------------------------------------------------------------------- |
| Input              | mouse pointer / touch pointer / keyboard   | accepted, uniformly via the dedicated drag handle                        |
| Section content    | non-empty / empty                          | accepted, both draggable                                                  |
| Section expansion  | expanded / collapsed                       | accepted, persisted independently per device; moves as a whole while preserving each device's original expansion state |
| Initial preference | missing / legacy / valid / corrupt         | accepted; missing, legacy, and corrupt use the default `projects -> conversations` |
| Surface            | Desktop / shared Web / mobile `/remote`    | the first two accept dragging; one order shared across devices; mobile only accepts the shared copy, drag pruned, keeping its independent layout |
| Window             | current / another open renderer / remount  | the current one updates immediately; realtime sync to another window pruned; remount restore accepted |
| Runtime delivery   | desktop-continuous / web-remote-replayable | ignored; ordering does not enter the runtime/realtime path                |
| Theme / locale     | Zai Light / Zai Dark; zh-CN / en-US        | accepted; using existing semantic tokens and bilingual copy               |

## Candidate And Pruning Decisions

| Candidate | Setup / action             | Expected result                                        | Status                                      |
| --------- | -------------------------- | ------------------------------------------------------ | ------------------------------------------- |
| SPO01     | view the sidebar with default preferences | projects above tasks, both sections expanded by default | accepted                                    |
| SPO02     | drag from the task section's handle above projects | the whole task section swaps, expansion state and content unchanged, order written to the local preference | accepted                                    |
| SPO03     | refresh or restart the renderer            | restores tasks above projects                            | accepted                                    |
| SPO04     | drag after collapsing or emptying a section | still swappable; no clearing of caches, workspace/task order, or expansion state | accepted                                    |
| SPO05     | focus the handle by keyboard and reorder   | same result as pointer ordering, the handle has a readable `aria-label` | accepted                                    |
| SPO06     | observe the order in another open window   | no realtime change required; that window reads the persisted value on next mount | pruned, renderer-local preference adds no broadcast |
| SPO07     | view or drag on mobile `/remote`           | the task-purpose label shows "任务" (Tasks), but no drag entry is offered and replayable recovery is unchanged | copy accepted; drag pruned, independent mobile layout |
| SPO08     | modify other "对话" (Conversations) copy across the product | keep the original copy                     | ignored, this round only adjusts the sidebar purpose section |
| SPO09     | reorder projects/tasks within any device   | all devices synchronously use the same order, no per-device ordering preference added | accepted, keeping a single renderer-local owner |
| SPO10     | collapse projects or tasks within any device | only that device's corresponding section collapses; other devices' expansion state unchanged and persisted independently | accepted, isolating expansion state by Source group key |

## Accepted Case And Evidence

| Case             | Setup                                            | Action                                   | Assertions                                                                                                         | Evidence                                                 | E2E                                                                              |
| ---------------- | ------------------------------------------------ | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- | -------------------------------------------------------------------------------- |
| CWP02 / SPO01-05 | fresh profile, only a conversation backing workspace | view, collapse, drag "任务" (Tasks) above "项目" (Projects), and reload | bilingual section semantics correct; action outside the collapse trigger; dedicated handle accessible; order and expansion state persisted independently; no project workspace row | DOM order + `aria-expanded` + localStorage + remount DOM | update the existing `conversation-session-conversation-workspace.test.ts`; no provider requests |

## E2E Handoff

- Reuse the formal CWP02; create no duplicate case.
- This is pure renderer interaction and produces no provider requests; the case-local fixture is empty and declares `noProviderRequests`, adding no provider response replay.
- The pointer E2E proves the real swap and reload restore; the keyboard/touch sensor contract is covered by focused component/source tests.
- It does not enter the Docker new admission flow; it keeps belonging to CWP02's current suite.
