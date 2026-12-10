# Web Embedded Browser Capability

## Background

The current right side pane's "browser" tab relies on the Electron `webview`, which suits desktop. The Web app and phone remote control run in ordinary browser environments; this version does not support an embedded browser tab and should not show any entry that would create one.

The project already has a similar boundary: opening a workspace on Web goes through `preferDirectoryBrowser` to a self-built directory picker UI, while desktop keeps using the system directory dialog via `platform.selectDirectory()`. Browser capability should use the same kind of platform capability boundary, not scattered checks inside individual buttons.

## Goals

- Desktop Electron keeps showing and supporting the right "browser" tab.
- The Web app / phone remote control do not show the "browser" tab entry.
- The command center does not register browser commands like `toggle-preview` and `add-browser-tab`.
- Deep browser tab creation callbacks do not create side pane browser tabs in shells without embedded browser support.
- Plain external link clicks can still open in a new Web browser tab; that is not the same as Spark's embedded browser feature.

## State chain

```text
Root platform props
  |
  |-- Desktop: supportsEmbeddedBrowser = true
  |       |
  |       |-- QuickPick registers browser commands
  |       |-- Side pane launcher/menu shows Browser
  |       |-- useAppPanels creates browser side pane tabs
  |
  `-- Web / mobile: supportsEmbeddedBrowser = false
          |
          |-- QuickPick omits browser commands
          |-- Side pane launcher/menu omits Browser
          |-- useAppPanels ignores browser tab creation requests
          `-- URL opening falls back to browser window.open
```

## Impact

- `packages/ui/src/root/types.ts`: Root/App props gain the embedded browser capability switch.
- `packages/ui/src/App.tsx`: passes the capability to quick pick, the panel hook and the shell layout.
- `packages/ui/src/hooks/useAppPanels.ts`: blocks browser side pane creation when unsupported.
- `packages/ui/src/quickpick/quickPickCommands.ts`: registers commands by capability.
- `packages/ui/src/app-shell/AnimatedSidePanePanel.tsx`: renders the open-tab and plus menu items by capability.
- `packages/web/src/main.tsx`: the Web root entry explicitly declares `supportsEmbeddedBrowser={false}`.

## Verification

- Unit tests cover that quick pick shows no browser commands when the embedded browser is unsupported.
- Unit tests cover that the side pane open-tab launcher returns no browser entry when the embedded browser is unsupported.
- Run `pnpm typecheck`.
- Run `pnpm lint`.
