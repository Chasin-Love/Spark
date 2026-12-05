# MCP UI registered display modes and the open card

`availableDisplayModes` is the display capability a page declares in the MCP Apps handshake. The host only shows modes both sides support. A tool row's `preferredDisplayMode: fullscreen` designates sidebar display: as long as the page supports fullscreen, the conversation always shows the open card and never renders inline; closing the sidebar does not return to inline either. Old pages that declare no capability follow the same rule. If a page only supports inline, inline is used per its registered capability.

| Page declares        | Entry in conversation              | Sidebar                    |
| -------------------- | ---------------------------------- | -------------------------- |
| Undeclared           | keeps inline / fullscreen          | can open                   |
| `inline`             | inline page, no sidebar button     | no auto-open, no switch requests accepted |
| `fullscreen`         | plugin open card, no inline page or pin button | opened by clicking the card button |
| `inline, fullscreen` | keeps the inline page              | can open; returns to inline after closing |
| Empty set or only `pip` | ordinary tool record            | no unsupported entries offered |

The undeclared and dual-mode behavior in the table above applies to tool rows that do not specify fullscreen; once fullscreen is specified, those two kinds also only get a sidebar entry. `showInline` or manual pinning cannot override that choice. The surface sidebar reads the display choice from the last successful result of the existing feed; failed or unfinished calls do not change it.

A page's declaration is only known after the handshake. So the first launch completes the handshake using the existing inert background surface, shows no guest before the capability is known, and does not consume the fullscreen auto-open preference. It launches after the resource result arrives; initialization errors can still be retried. Undeclared mode is compatible with old pages.

```text
Successful tool result → unique page owner background launch → initialized / capabilities
                                         ├─ inline available → inline anchor
                                         └─ fullscreen available → card button / first-time preference → sidebar anchor
fullscreen registered or tool row specifies fullscreen → closing the sidebar → opens the card; the same guest stays alive
Remounting a historical tool row → reads the same owner; an already-consumed auto-open does not run again
```

The display constraints apply to the guest's anchor choice, the switchable modes in hostContext and page requests alike. A fullscreen-only page requesting inline stays fullscreen and does not close the sidebar; an inline-only page requesting fullscreen stays inline. Page capabilities belong to the existing page owner, with no extra copy kept in React. Identity, generation, tool result routing and the continuous/replayable boundary keep their original ownership.

Hiding inline, closing the sidebar and switching sessions only change the display anchor; they do not call reload / suspend / destroy, create no new WebView, and do not re-read resources or re-handshake. The background keeps the same guest, and the plugin's in-memory state and async execution continue; reopening the sidebar reuses that instance. Regression also asserts the guest ID, launch count, resource read count, internal React state and background execution are all preserved.

The open card uses the existing PluginIcon: plugin icon on the left; plugin name and "open in sidebar / already open in sidebar" in the middle; sidebar icon and an "open" button on the right. Name and icon reuse the session catalog projection, falling back to the plugin short name and a generic plugin icon when missing. File names, page counts or progress are never guessed from arbitrary tool arguments. Closing the sidebar, returning to the conversation and expanding history do not restore inline for fullscreen-only. Long names are ellipsized while action buttons stay; semantic tokens, light/dark themes and both languages are used.

Web, phone and remote workspaces keep using the ordinary tool record from when MCP guests are unsupported; no new sandbox capability is added.

Verification: extend the real Electron timeline `mcp-apps-host-e2e.mjs --rows-only`, covering hidden-before-handshake, fullscreen-only manual open/close/request inline/remount/new call, inline-only rejecting fullscreen, undeclared and dual-mode compatibility, and failure and cancel gates. Targeted unit tests cover mode intersection, request side-effect freedom and session icon projection; `--managed-only` regresses the Web/remote fallback and page retention. The controlled Electron evidence here does not represent Windows/Linux or real phone device verification.
