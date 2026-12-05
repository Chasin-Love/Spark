# Windows Page Top-Left Logo

## Scope

- The Windows desktop `SettingsPage` gains the app logo at top-left.
- Brand marking only; no click behavior is added, and existing back, open-workspace and settings-section interactions are unchanged.

## Implementation

- The UI uses `packages/ui/src/WindowsTopLeftLogo.tsx`, uniformly reusing the static `ZCodeStartupLogoBadge`.
- `SettingsPage` renders the component only when `isWindowsDesktop`, keeping the top `app-region:drag`.

## Desktop Logo Style Migration

- The Windows/Linux workspace top-left and the Windows settings page reuse `ZCodeStartupLogoBadge`'s compact look: 20px gradient base, 4px radius, 1px white/20 stroke, 13px-wide inline SVG, height kept proportional, breathing animation off.
- The workspace keeps the existing 28px click area, navigation position, sidebar toggle callback and hover icon; keyboard focus also shows the sidebar icon. The settings page keeps its original positioning and display semantics, adding no click behavior.
- The logo's outer placeholder is 20px; the workspace keeps the 28px click area, and the settings page keeps 17px/19px at the top-left of the outer placeholder, preserving the original center. The startup and onboarding pages' default 96px logo and the macOS/Web/mobile entries keep their looks.
- The standalone title bar, native window controls, panel buttons, radius and spacing are not migrated. State is still managed by the existing Sidebar owner, adding no state, protocol or remote message chain.
- Regression: component tests verify the static SVG, sizes and default hero; SPT-E2E-000 verifies workspace logo size, hover and click toggle; UP-00 verifies the settings page logo and dual-theme positioning. Results are recorded in the coverage matrices.
- E2E preconditions reuse the local account control-plane mock, so mock credentials do not trigger a live 401 and block screenshots; the workspace uses the standard startup-prep helper to wait for first paint and skip the profession guide, never substituting a modified product login state or hidden dialogs for verification.

Final size verification: 20px base, 13px SVG, 4px radius, 28px workspace click area. 8 component tests, typecheck, typecheck:e2e, lint and architecture checks pass; Windows SPT-E2E-000 run desktop-e2e-20261009074039183-p26228-1224c47db4432985, UP-00 run desktop-e2e-20261009074139434-p10168-0faa703391ebcbc2 均通过。Linux 真机待补。
