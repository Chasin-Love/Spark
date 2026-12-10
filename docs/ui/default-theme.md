# Default Theme

## Current policy

- On first app launch, when there is no persisted `forge-theme` value locally, the default theme is `dark`.
- Once the user switches the theme manually, the locally saved value keeps taking priority and is not overwritten by the default.

## Implementation locations

- Zustand store default: `packages/ui/src/store/index.ts`
- Fallback value of the old `useTheme()` hook: `packages/ui/src/useTheme.ts`
