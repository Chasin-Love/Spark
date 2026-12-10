# Todo 46: Model Reorder Visual Continuity and List-Border Closeout

> Status: completed
>
> Date: 2026-08-28
>
> Source: manual experience of the macOS Provider settings page

## 1. Problem

After dragging a model on the Provider settings page and releasing, the model row briefly returns to its old position before jumping to the target position. The final order is usually saved, showing the
`modelOrder` computation and persistence are not lost; the problem occurs between `dnd-kit` ending the temporary transform and the formal Settings View confirming the new
revision.

The bottom of the model list also shows an edge line thicker than the row dividers. That visual is not the product design: the list should have only one single-layer outer frame, and models should have only
one divider between them.

The enable capsule in the Provider title stays as-is after discussion. This Todo does not change it to a Switch: an editable Personal Provider and a read-only state decided by the
Account Overlay are not exactly the same interaction semantics, so the current combined state/action presentation can keep being used.

## 2. Root Cause

Model reorder currently runs `setModels(next)` synchronously only once in `InlineEditableProviderCard`, but unlike Provider reorder it does not keep the
user's latest order as a pending intent until the formal Settings View confirms it:

```text
Pointer Up
    |
    +--> dnd-kit clears the transform
    |
    +--> local setModels(next)
    |
    +--> Config write / Registry refresh
    |
    `--> when the provider prop updates, unconditionally setModels(authoritativeModels)
```

So one local state update cannot cover the async confirmation window, old View re-projection and consecutive drags. Bugfix 02 once assumed the Model
`setModels(next)` was already sufficient, but that conclusion was not verified with a controlled delayed save and upstream old-View re-projection at the time.

The list styles put the outer frame and `divide-y` together on the parent container holding the DnD runtime subtree. However the browser actually projects DnD's auxiliary
DOM, border responsibility is not explicit enough; the last visible model row must not rely on "last DOM child" to decide whether to draw a divider.

## 3. Target Design

Model and Provider reordering reuse the same UI pending semantics:

```text
Authoritative modelOrder -----------------------+
                                                 |
Drag End --> Pending Model Reorder --------------+--> Rendered Model Order
                    |
                    +--> Settings View aligns --> clear Pending
                    `--> save fails -----------> roll back Authoritative
```

- Personal Config and Settings View remain the persistence and formal-read authority;
- pending exists only on the current settings page and never enters Config, Registry, Selection or Runtime;
- when upstream pushes a Provider View with the same members but the old order, pending is not overwritten;
- on member changes, Provider/Environment switches or save failure, exit pending safely;
- consecutive drags are saved in interaction order, and an old completion result must not overwrite the latest order;
- model edit, enable/disable and delete keep resolving by stable Model ID, never relying on a display index that may change.

The list border changes to an explicit structure:

```text
List container  -> single-layer rounded outer border
Model row       -> single-layer bottom divider
Last model row  -> no bottom divider
```

## 4. Implementation

1. Add failing tests first, covering that receiving an old authoritative array during pending still keeps the target order.
2. Model reorder reuses `useOptimisticReorder`, and visible models are projected by `renderedIds`.
3. The model row's edit, enable/disable and delete callbacks use the Model ID, not the display index.
4. Remove the handwritten `previous/next/setModels` rollback branch of Model reorder, avoiding two pending mechanisms.
5. The list outer frame keeps a single-layer border; row separation changes to an explicit `border-b` turned off on the last row.
6. Add a Desktop E2E: after dragging a model, observe that the old order never appears between release and save confirmation.

## 5. Verification

- UI unit tests: controlled delay, old View re-projection, failure rollback, consecutive reorder, member changes;
- Provider settings E2E: no DOM-order flashback after a real pointer drag;
- border structure test: one outer frame, no divider on the last row;
- `@spark/ui` typecheck and targeted tests;
- Desktop E2E typecheck；
- root `pnpm typecheck`, `pnpm lint`, format check and `git diff --check`.

## 6. Implementation Results

- Model reorder now reuses Provider reorder's existing `useOptimisticReorder`; an old Settings View does not overwrite the target order the user just released before the formal revision
  aligns; save failure, member changes and Provider/Environment switches still exit pending.
- Model edit, enable/disable and delete now resolve by stable `modelId`, avoiding operations landing on the wrong model when the display index changes during reorder.
- The Model list drops the parent container's `divide-y`; each row explicitly owns its divider, and the last row draws no bottom divider; the outer frame stays single-layer.
- The Provider enable capsule is unchanged.
- Added Desktop E2E `MP-UI-03`, using a real pointer drag and recording DOM order, preventing a flashback to the old order after the target order appears.

Verification results (2026-08-28):

- `pnpm exec vitest run packages/ui/test/modelProviderModelRowEditor.test.ts packages/ui/test/useOptimisticReorder.test.ts`：
  43 passed;
- `pnpm exec tsc -p packages/ui/tsconfig.json --noEmit`: passed;
- `pnpm --filter @spark/desktop typecheck:e2e`: passed;
- `pnpm typecheck`: passed;
- `pnpm lint`: 0 error, 33 pre-existing warnings;
- changed files passed `oxfmt --write` and `git diff --check`; the repo-wide `pnpm fmt:check` is still blocked by pre-existing parse issues in the Electron upstream fiddle
  HTML and `apps/spark-cli/tests/gb2312.js`;
- Desktop E2E completed a production build, but the current Linux host has no `xvfb-run`, and Chromedriver cannot create a session for lack of a Display before the test code runs;
  the case itself has passed E2E TypeScript validation and awaits a graphical environment to execute.
