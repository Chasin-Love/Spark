# Chat Model Select Menu

> **Current status**: the chat side has migrated to the V4 composer.

## Goal

The chat input reuses `ModelConfigSelect`. The Composer merged panel uses a Popover to host the Provider, the plain search bar, the listbox model list, and the native slider; other call sites keep using DropdownMenu.

## Current implementation

- `packages/ui/src/ModelConfigSelect.tsx`
  - Non-Composer call sites render the model menu with the existing `DropdownMenu` component, keeping `bg-menu`, compact row height, and keyboard menu semantics.
  - With multiple providers, the top-level menu shows providers; hovering or keyboard-expanding a submenu shows that provider's models.
  - The Z.ai / BigModel family shows a short badge for the current connection method in the group title, e.g. `Start`, `Individual`, `Team`,
    `API`; connection badges use a borderless weak-surface round pill, and model items themselves do not repeat the badge. The connection method only switches on the settings page; the input menu just consumes the current selection.
  - With a single provider, the top-level menu shows the model list directly, without an extra provider layer.
  - Composer models use `role="option"` and `aria-selected` for single-select state; other call sites use `DropdownMenuRadioItem`; models restricted by the currently running task use disabled semantics with a lock hint and do not trigger a switch.
  - When a model config's input types include any non-Text value, a compact localized "Vision" badge follows the model name. The badge is a lightweight round pill: thin border, weak-surface background, `text-ui-xs` medium weight; it belongs to the left-side model content and the trailing selected checkmark position is unchanged. It only describes input types already declared in the provider registry and does not promise the current adapter can actually send the corresponding attachments.
  - `Ctrl+M` only opens the model menu; it does not cycle through models in order. A model switch must be an explicit user choice in the menu.
  - Trigger copy changes reuse the toolbar rolling-label animation, consistent with the mode / thought-level controls; with system reduced motion on, the copy is replaced statically.
  - A custom provider's display identity resolves as `providerName.trim() || providerId`, consistent with the menu; when the name is missing, empty, or all whitespace, the trigger still generates the `providerId/` prefix and full title. Prefix visibility is still decided by the seven-level compression. Built-in account plans keep the model-name-only rule.
  - The composer trigger applies seven-level cumulative compression against actual remaining space: Computer Use square → mode square → Plan square → think icon + small green bar → hide provider-text → think square (green bar hidden) → model square. Each level stops as soon as it fits, and expansion restores in reverse order. While the model name is shown it keeps a full single line with the dropdown arrow; the last level switches straight to a 28px Lucide `Package` icon button and hides the arrow, with no extra width-threshold text ellipsis. See the rules in [CUA composer layout contract](../superpowers/specs/2026-08-18-cua-composer-entry-design.md). The provider prefix and model name must stay structured nodes, never split from the final copy on `/`; the button title and rolling-animation key keep using the full identity text. Normal and reduced motion share the same single-line container structure so provider and model are not split into two lines by truncation styles. Desktop split view, regular Web, and mobile Web share this rule.
  - Model items likewise treat the model ID as an opaque string; `openrouter/ox-alpha` or deeper `/` levels play no part in capability detection or name splitting, and the selection value keeps the full ID.
  - While a model switch is pending, the loading spinner sits after the copy so the model name's left-side width does not change and cause visual jumping.
  - The "Manage models" entry stays caller-controlled: only the host component changes, not the settings navigation path.
- `packages/ui/src/v4/composer/V4ComposerToolbar.tsx`
  - It only passes the chat toolbar's model grouping, lock state, and switch callback into `ModelConfigSelect`.
- `packages/ui/src/v4/ConversationComposer.tsx`
  - The three config pickers (mode, model, thought depth) share composer-local open state; at most one
    picker is expanded at any moment. Clicking another trigger requires the old picker to exit its visible state first, while the later-clicked picker
    stays open.
  - A late close callback from the old picker may only clean up itself; it must not close the sibling picker that has already taken over.
  - The picker owner is valid only within the current `workspaceKey + sessionId/draft scope`; it must be cleared synchronously
    on scope switch. A `ConversationComposer` React instance may be reused across task/draft, but open state must not survive across scope
    or pop open automatically.

## Compatibility boundaries

- Desktop and Web share the same React component; menu interaction introduces no platform-specific logic.
- Picker mutual exclusion belongs to a single composer instance: it does not enter the global store and does not sync across pane, window, or
  desktop continuous / web-remote replayable boundaries.
- Mobile Web keeps avoiding forced input-focus restore after the menu closes, so touch devices do not raise the system keyboard over the menu; the model trigger keeps no mobile-specific fixed width, text truncation, or provider clipping logic, relying uniformly on the composer's available-space arbitration.
- The Spark Agent's provider model menu filters by runtime endpoint format; the current catalog may contain
  Anthropic-compatible, OpenAI-compatible Chat Completions, and OpenAI Responses models; the Bot `/model`
  entry reuses the same provider capability boundary.
- Selections for an existing session write to the CLI via V4 `switchModelConfig`; draft selections are written by `useDraftConfigControl` to
  `draftConfigRef`, the workspace default, and the warmed-up session. Remote restore must preserve workspaceIdentity /
  remoteSessionId and must not go through the legacy task model write.
