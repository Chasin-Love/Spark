# Bugfix 02: Provider bounces back then jumps after drag release

> Status: Completed (automated verification passed; macOS Electron manual recheck pending this round's dev package)
>
> Date: 2026-08-27
>
> Source: macOS Spark Provider Settings manual experience and implementation-chain audit

## 1. Problem

After dragging a custom Provider on the Provider settings page, the drag itself follows the pointer correctly, but on mouse release the list first returns to its pre-drag position,
then jumps to the target position.

Model sorting, after a full call-chain audit, is not part of this problem: the upper layer of `SortableProviderModelList`,
`InlineEditableProviderCard`, synchronously runs `setModels(next)` before the async save, and already has the correct optimistic projection. This Bugfix does not stack a second layer of Pending state onto
Model.

The order the user observed is:

```text
拖到目标位置
      |
      v
松手后回到旧位置
      |
      v
稍后跳到目标位置
```

The final config usually saves successfully, so this is not a wrong sort algorithm, nor a lost Personal Config, but a visible stale-state window between the temporary drag state and the async
persisted fact.

## 2. Root cause

During a drag, `dnd-kit` temporarily moves the Sortable element via `transform`. After release, it ends this drag and clears the temporary
`transform`; at this point the page is still rendered by the old `navigationGroups` / `modelIds` passed in by the parent component.

The current `onDragEnd` only computes the new order and calls the async save, without synchronously changing the order used for rendering:

```text
Pointer Up
    |
    +--> dnd-kit 清除 transform
    |       |
    |       `--> Renderer 仍持有旧 Settings View
    |                   |
    |                   `--> 元素按 transition 回到旧位置
    |
    `--> reorderPersonalProviders
             |
             v
        Personal Config 文件锁与原子写入
             |
             v
        Registry refresh
             |
             v
        Provider Settings View onDidChange
             |
             v
        React 收到新顺序并重新排列 DOM
```

So the UI first shows "the old fact after the temporary drag state ends", then shows "the new fact after persistence completes". After the Provider refactor moved sort writes
into Personal Config, the Registry and the formal Settings View, this correct but async chain made the old problem more visible.

This is not any of the following:

- not a wrong target index in `arrayMove`;
- not caused by the whole Provider row being the drag area;
- not a fault in the CSS transition itself;
- not that the Registry or Personal Config should be changed to synchronous IO;
- not that another Provider Config needs to be added or the formal Settings Service bypassed.

## 3. Fix principles

The persistence authority stays unchanged:

```text
Personal Provider Config
        |
        v
Provider Registry / Settings View
        |
        `--> 最终确认的 Provider 顺序
```

What the UI adds is only an optimistic projection while one interaction is not yet confirmed:

```text
正式 Settings View 顺序 -------------------------+
                                                  |
Drag End --> Pending Reorder（瞬时 UI 状态） -----+--> 当前渲染顺序
                    |
                    +--> 保存成功且 View 已对齐 --> 清除 Pending
                    |
                    `--> 保存失败 ---------------> 回滚到正式 View
```

`Pending Reorder` is not persisted, not cross-page, does not enter the Registry, and does not take part in Model Selection or model execution. It only solves the visual continuity of one
user action from release to formal View confirmation, and does not form a second domain fact.

## 4. Approach

### 4.1 Synchronously commit the optimistic order on release

- `onDragEnd` first computes the complete target order from the currently rendered order;
- in the same event handler it synchronously updates Pending Reorder, so React already renders in the target order when `dnd-kit` clears the transform;
- then it saves through the existing `ProviderSettingsService`, without bypassing the Facade, Config Repository or Registry;
- the stale-state window is not masked by disabling the transition, delaying Drag End, keeping a fake transform or forcibly manipulating the DOM.

### 4.2 Confirm or roll back via the formal View

- Once the Settings View arrives and matches this target order, clear the corresponding Pending Reorder;
- on save failure, roll back only the Pending Reorder still belonging to that operation, and record the failure reason with the UI logger;
- a late old request must not overwrite a newer sort the user started afterwards;
- on page unmount or Environment switch, discard Pending Reorder directly and go by the target Environment's formal View again.

### 4.3 Consecutive drags keep the final order consistent

When the user drags again before the first save completes:

- the new order must be computed from the current optimistic order, without reading back the old View;
- sort writes are serialized in interaction order, or merged into "save the current latest target order";
- any earlier success, failure or View push must not clear a newer Pending Reorder;
- when no operation is in flight at the end, the UI order, Personal Config and Settings View must agree.

### 4.4 Do not change Model sorting

- Model sorting continues to be synchronously updated into local `models` by `InlineEditableProviderCard` before commit;
- save failure is still rolled back by that form owner, showing the existing save error;
- Provider Pending Reorder is not generalized into a domain-layer generic sort DTO;
- add a regression assertion proving the existing Model chain is not broken by the Provider fix.

## 5. State ownership

| State                    | Owner                     | Lifecycle                            | Purpose              |
| ------------------------ | ------------------------- | ------------------------------------ | -------------------- |
| `providerOrder`          | Personal Config           | persisted                            | user sort authority  |
| Order in the Settings View | Provider Settings Service | Registry revision                  | UI's formal read fact |
| Pending Provider Reorder | Provider Settings UI      | single page, single Environment, single or consecutive interaction | immediate visual projection after release |
| `dnd-kit transform`      | Sortable component        | one pointer/keyboard drag            | displacement during the drag |

Pending Reorder is not written into the Zustand global settings state; it needs no cross-window sync, and does not affect Desktop continuous, Mobile
replayable, Remote Workspace, Session Selection, queue or recovery semantics.

## 6. Tests

Write failing tests first, then implement the fix:

| Case    | Setup                                | Action             | Assertions                                     |
| ------- | ------------------------------------ | ------------------ | ---------------------------------------------- |
| BF02-01 | Provider save Promise with controlled delay       | drag and release         | Rendered in the target order before the Promise completes, not back to the old position     |
| BF02-02 | Provider save fails                    | drag and release         | Optimistically shown first; after failure, the formal order is rolled back and the error recorded       |
| BF02-03 | First Provider save not complete           | drag twice in a row       | The second is based on the optimistic order; a late result does not overwrite the final target     |
| BF02-04 | New Provider Settings View matches the target | save completes           | Pending is cleared, and later formal refresh causes no second jump     |
| BF02-05 | Model save Promise with controlled delay       | drag a Model and release  | The existing form's optimistic order stays stable, with no second layer of Pending added |
| BF02-06 | Keyboard Sortable operation                   | complete a Provider reorder | Same optimistic update and confirmation semantics as a pointer drag    |
| BF02-07 | Switch Environment / page unmount          | Pending exists         | The old Environment's order is not carried into the new page            |

Keep the existing pure-function sort tests; the new interaction tests must control the save Promise and assert the DOM order "before the save completes", and not only wait for the final
View to verify the result, otherwise the regression cannot be prevented from recurring.

## 7. Completion gates

- After release the Provider stops directly at the target position, with no regression in existing Model behavior;
- no flash back of the old order under slow file IO or slow Registry refresh;
- save failure can roll back, and consecutive drags satisfy latest intent;
- Personal Config and the Settings View remain the only persistence and formal read authority;
- no synchronous file IO, manual DOM sorting, fixed delay or second Config is added;
- Provider Settings targeted tests, UI typecheck, root `typecheck`, `lint` and format checks pass;
- the macOS Electron runtime rechecks visual continuity with the save chain or consecutive drags artificially slowed.
