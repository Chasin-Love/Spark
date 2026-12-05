# UI development rules

This file supplements the [root rules](../../AGENTS.md), covering components, pages, styles, hooks, and UI state changes.

## Design and platform

- Read [DESIGN.md](../../DESIGN.md) before changing the interface, and follow its rules for color, hierarchy, sizing, fonts, corner radius, component reuse, responsiveness, theming, and i18n. For the plugin store also read [CONTEXT.md](../../CONTEXT.md).
- Check both desktop and mobile Web; visual verification uses the current light/dark themes defined by DESIGN and considers different language lengths.
- Platform operations go through \`usePlatform()\` / \`IPlatformService\`, never calling \`window.zcode\` directly. Platform implementations are isolated by injection: Desktop entry [desktopPlatform.ts](../desktop/src/renderer/src/desktopPlatform.ts), Web entry [main.tsx](../web/src/main.tsx).

## Services and state

- Components access services through [hooks](src/hooks/), with the hook using \`useServices()\`; components never take services or touch Repos directly. Reuse existing hooks; the concrete exports follow the source.
- Use the [Zustand store](src/store/) with StoreProvider; subscribe through selectors, for example \`useSparkStore(selector)\`. Keep the existing Provider dependency order, and do not build a second set of services or business state inside a component.
- Cross-window fields like theme and locale sync over broadcastService's \`state:\` channels; keep the \`applyingBroadcast\` loop-prevention semantics when broadcasting.
- Business state ownership for task/session, submitted input, etc: [runtime boundaries](../../docs/agents/runtime-boundaries.md). The UI keeps drafts and display projections and cannot take on a second accepted queue.
- Hooks/Provider files containing JSX use \`.tsx\`.

## Debugging and verification

- Logs uniformly use [src/logger.ts](src/logger.ts), which writes both console and a local file; do not use \`console.log\` or \`window.zcode.log\` directly.
- Locate interaction bugs with logs or browser/CDP execution evidence; keep the Chinese comments explaining non-obvious root causes.
- Interaction changes maintain E2E per the root verification matrix; pure visual changes get desktop/phone and theme verification per the matrix. The existing React skill may be used per task for relevant React problems; it need not be loaded for pure doc changes.
