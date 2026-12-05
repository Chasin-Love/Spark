# Settings page sidebar layout

The settings page uses a desktop-style left-right split structure, uniformly converging to the semantic tokens in [DESIGN.md](../../DESIGN.md#color-palette):

- The outer container uses `bg-background + border-border`, forming an independent settings workspace.
- The left navigation uses `bg-sidebar`, carrying the back button, grouped navigation and the current group description.
- The left navigation responds to window width: at `lg` and above it keeps the 264px text sidebar, i.e. 256px content width plus 8px safety margin; below `lg` it collapses to a 64px icon sidebar, hiding visible text and exposing the back and group entry titles via tooltips, avoiding narrow windows squeezing the right settings content.
- The right content area keeps `bg-background`, with the title separated from settings content, and the body width converged to a medium reading column.
- Setting item cards uniformly use `bg-card + border-border`; in-row dividers uniformly use `border-border`.
- Interactive controls prefer `bg-input / border-input-border / bg-hover / bg-selected`, avoiding locally assembled new neutral color values.
- The generic `Card` base also converges to `bg-card + border-card-border + text-foreground`, avoiding page components re-handwriting card outline semantics.

## Settings fuzzy search

The settings navigation top provides "search settings". The wide sidebar shows a search entry with text; the narrow sidebar and narrow-screen Web show a search icon. Clicking opens the shared search dialog; typing live-shows setting item names and their categories, supporting up/down keys, Enter, Escape and clear.

- Scope: the fixed setting rows of the General, Appearance, Behavior & Tools, Browser, Computer Control, Memory and Archive pages, plus all currently visible category entries. The resource management pages are entered through categories; user-created dynamic resources such as models, plugins, MCP, skills and keybindings keep using each page's existing search; config values, secrets or resource bodies are not indexed. Operations depending on feature enablement, like macOS authorization, are entered through the corresponding category; hidden operations are not indexed.
- Matching: current-language and English names; case, whitespace and fullwidth differences ignored; supports consecutive fragments, ordered characters, zh full pinyin and pinyin initials. Names match before description text; same-level results keep the original category and settings order. No new network requests.
- Results follow the current platform entry gates; desktop-only, Windows Shell, tray and browser-import rows obey the existing conditions. Dynamic workflows read the same availability projection and are not shown while loading or when an old Host does not support them.
- Selecting a specific setting item: closes search, goes through the original category navigation; after the setting row mounts, it scrolls into the visible area and gains focus, marked with a semantic emphasis background, auto-removed after about 2 seconds, keeping focus and scroll position. Locate only - no control operation, no config value change. Reselecting the same item re-locates it and starts a new 2-second highlight round; an expiring old round must not clear the new round's highlight. Ordinary category navigation clears the highlight immediately.
- Selecting a category result follows the original navigation semantics. Search input does not change the current category; no-match shows a localized empty state. Escape first clears a non-empty query, then closes the empty-query dialog; Escape is not handled during IME composition. Reopening search starts from an empty query.
- The search draft is held only by the search component; the target is held by SettingsPage. The fixed index references existing translation keys; rows use stable searchIds. Hidden sections are not mounted early; rows consume the target when actually mounted, without relying on delays, DOM polling or a second settings state sync.

```text
category config / platform conditions / current language → read-only search index ← search term (Search)
selected result → SettingsPage original navigation + locate target
         → target section mounts → SettingsRow matches stable id → scroll / focus / highlight
                                                 → after 2 seconds only the highlight is removed
ordinary navigation → clear the locate target; settings service and save callbacks unchanged
```

The affected layers are `presentation` / `option-source`. Desktop and Web share the entry and locating; narrow screens only change layout, adding no settings entry to `/remote`. Setting values still belong to the original services, and the recent category still belongs to the original navigation preference. Concrete resources' search, Host, protocol and persistence all stay independent.

| Case | Setup, action and assertion                                                                                                       | Status                  |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| SS01 | in the zh UI, search fixed setting items by name fragments, ordered characters, full pinyin, initials, English case/fullwidth words and descriptions; results show the owning category; unmatched and hidden items do not appear           | covered, pending review |
| SS02 | search does not switch categories; click/Enter jumps to and focus-highlights the concrete row; reselecting the same item re-locates; ordinary navigation clears the highlight; clear, Escape, empty-state and reopen behaviors correct; config values unchanged | covered, pending review |
| SS03 | wide desktop, narrow desktop, 390px Web CSS conditions, zh/English and Zai Light / Dark: entry, search, results and locating visible with no horizontal overflow                              | covered, pending review |
| SS04 | about 2 seconds after locating, the highlight is removed but focus and position kept; reselecting the same item during highlight restarts the timer; the old round must not clear the new highlight early                                   | covered, pending review |

Case file: `packages/desktop/test/e2e/settings/general/settings-navigation-search.test.ts`. Real Windows/Linux and phone real-machine verification is listed separately; CSS platform simulation is not treated as real-machine coverage. Manually re-reviewed and promoted on 2026-11-10; two rounds of formal replay evidence are in the [promotion list](../testing/e2e-business-scenarios.md#2026-11-10-人工复核与转正回放); no new Docker/three-platform CI admission was added.

Acceptance record (2026-11-09): macOS Electron offline replay SS01-SS03 passed (3/3), evidence: `packages/desktop/.e2e-artifacts/desktop-e2e-20261109081139737-p93950-33ccf68a27f3d9c9`. SS02 enumerated all fixed setting items visible at the time from an empty query, clicking each and checking the real row's focus, highlight and visible position. SS03 covered 1200px / 600px desktop and 390px Web CSS conditions, zh/English, Zai Light / Dark, 12 screenshot groups total; no Windows/Linux native or phone real-machine runs. The first collection-mode run stopped at the before hook for lack of a model address, executing no product assertions; the pass records above come from the explicit

Supplementary acceptance (2026-11-09): highlight expiry and re-hit SS04 passed; SS01-SS04 all passed (4/4). Run evidence: `packages/desktop/.e2e-artifacts/desktop-e2e-20261109082653997-p49461-25a16796e2a7ea40`. SS04 crossed the old round's expiry point in real time, confirming the new highlight stayed; after expiry, focus and position confirmed unchanged. Platform coverage as above.

## Navigation groups

The settings entries keep their original routing semantics, but split into three visible groups by user task:

- Basic settings: General, Interface, Model Settings, Browser, Computer Control, Remote Devices, Keyboard Shortcuts. Computer Control and Remote Devices follow the existing platform visibility; on desktop, Remote Devices immediately follows Computer Control.
- Agent capabilities: Personalization, Behavior & Tools, Memory, Subagents, Plugins, MCP Servers, Skills, Commands, Hooks. "Behavior & Tools" immediately follows Personalization, concentrating Agent interaction, tool policy and message display configuration.
- Data & statistics: Index, Usage Statistics.

Group titles belong to the navigation structure and are not clickable entries. The wide sidebar shows localized titles; when collapsing to the 64px icon bar below `lg`, visible titles are hidden and group boundaries are kept with faint dividers. Each group uses its own accessible group name; entries in a group keep tooltips, `aria-current` and the original test ids. The sidebar has no separate Onboarding entry: the migration wizard is entered from the "Migrate" button on the "Data & statistics → Data sync" page, and the profession onboarding from the "Open onboarding" on the "General" page.

Grouping only affects the navigation visual and semantic structure of the shared desktop/web settings page; it does not change settings section ids, the recently-visited section, explicit jump intents, content routing or persistence. The phone `/remote` currently has no settings page entry, so no mobile-specific interaction is added; narrow windows only verify the responsive icon-bar behavior.

Current entry responsibilities:

- General: manages app settings like language, interface mode, terminal, network, notifications, updates and data directory; the language label is no longer repeated under the title.
- Behavior & Tools (`agentBehavior`): migrated from General: tool search, enhanced Find and Grep, interaction behavior, auto-continue on question, plugin auto-recommendation, dynamic workflows, full model I/O retention, show thinking process, show todos; plus reply language ([Agent reply language](../i18n/agent-reply-language.md)). Tool search and enhanced search are one group; reply language is the first row of the second group, which has eight items total; terminal Shell stays in General's terminal group. Dynamic workflows follow the original visibility conditions; the automation page's settings entry jumps to this category.
- Models: uses the Lucide `Package` icon.
- Plugins: uses the Lucide `Blocks` icon, consistent with the plugin default icon in the settings page.
- MCP: uses the Lucide `Server` icon.
- Code Preview: manages code block theme, line numbers, word wrap and font size, keeping the light / dark dual preview.
- Model Providers: manages the model providers, credentials and available models used by Spark Agent.
- Skills: manages project-level and user-level skills.
- MCP Servers: manages generic and Spark Agent MCP configuration.
- Commands: manages `.md` command files of different Agent CLIs.
- Hooks: manages task lifecycle hooks.
- Index: manages workspace index related capabilities.
- Browser: manages the Browser Use official plugin switch, one-time Chrome data import and built-in browser data cleanup.
- Usage: view app and coding plan usage.

Stale jump intents to hidden sections left in historical windows fall back to the visible default section, avoiding a blank settings page.

## Blocking interaction isolation

Once the settings page is open, it is the window's only interactable main surface. The underlying workspace stays mounted to keep session subscriptions, drafts, terminals and layout state, but must be marked both `aria-hidden` and `inert`; hiding with only opacity and `pointer-events` is not enough, because permission cards' auto-focus could still steal focus from the settings form.

```text
CLI pending interaction
  -> conversation snapshot keeps updating
  -> the workspace covered by the settings page (mounted + aria-hidden + inert)
       |-> does not focus Permission / AskUserQuestion
       |-> receives no keyboard or pointer interaction
       `-> task badges / system notifications can still alert

the user explicitly returns to the workspace or clicks a task notification
  -> the settings layer closes
  -> the workspace removes inert
  -> pending interactions are shown in the original task's bottom dock
```

| Current surface | Background event    | Expected result                                     |
| --------- | -------------------- | ----------------------------------------------------- |
| settings page   | ordinary permission request | settings page, form values and current focus unchanged; the request stays in the original task |
| settings page   | `AskUserQuestion`    | same surface-isolation rule as ordinary permissions; no forced switch back to the conversation |
| settings page   | request completes or auto-ends | only the background task projection updates; the settings page does not switch |
| workspace       | permission or Q&A still pending | shown per the existing bottom dock interaction and response allowed |

This boundary only constrains renderer surfaces and focus ownership; it does not modify the protocol or recovery semantics of `pendingInteractions`, request countdowns, permission responses, task notifications, desktop `desktop-continuous` or phone `web-remote-replayable`. The phone `/remote` without the desktop settings overlay keeps using the existing mobile interaction; no new remote-control behavior is derived from this case.

This adjustment only changes UI structure and visual hierarchy; it does not change the underlying settings state, persistence or the shared desktop/web settings logic.

## Behavior & Tools category acceptance (SAB, 2026-11-06)

This round only migrates settings display locations. `SettingsPage` keeps reading settings and providing the original save callbacks; plugin auto-recommendation and dynamic workflows reuse existing components; no settings copies or persisted-key migrations are added. The new category supports recent-visit restore and explicit navigation; zh, English, Japanese, Korean and Russian share the same layout.

```text
settings navigation → Agent capabilities / Behavior & Tools → original controls → original save callbacks / settings service
settings service snapshot → SettingsPage / original settings components → current control values
```

| Case  | Acceptance                                                                 | Status                                          |
| ----- | -------------------------------------------------------------------------- | ----------------------------------------------- |
| SAB01 | General has no language label or migrated-out items; the new category is inside Agent capabilities, ten items follow the existing display conditions        | covered, pending review                         |
| SAB02 | after changing controls in the new category, values really persist; leaving, reopening and refreshing restore values and category                 | covered, pending review                         |
| SAB03 | 1200px desktop and 390px Web layouts, light/dark themes, zh/English readable with controls not horizontally overflowing         | covered, pending review; platform simulation is not equal to phone real-machine |
| SAB04 | reply language: Enter and blur save, Esc restores, whitespace trimmed, clearing deletes the field; kept after reopen and refresh | covered, promoted after manual review on 2026-11-11          |

Reply language (added 2026-11-11) does not go through the settings service save callback: the value is held by Main, and the settings page writes via `platform.setReplyLanguage`; reads still use the settings service snapshot (Main broadcasts `settings-changed` to refresh after writing). Web remote control lacks this platform method and shows a local hint. SAB01's item list and SAB03's layout screenshots both add this row.

Automation: `packages/desktop/test/e2e/settings/agent/settings-agent-behavior.test.ts` (SAB01-SAB03) and `packages/desktop/test/e2e/settings/agent/settings-agent-behavior-reply-language.test.ts` (SAB04), both promoted. The existing tool-search, enhanced-search, auto-continue-on-question, dynamic-workflow, plugin-auto-recommendation and interaction-behavior cases migrated their entries in sync.

This round SAB01-SAB03 passed on macOS Electron (3/3), evidence: `packages/desktop/.e2e-artifacts/desktop-e2e-20261106114045260-p41350-19f4f24cf5ed027c`. Covers zh/English, Zai Light / Zai Dark, 1200px desktop and 390px Web CSS condition simulation; no Windows/Linux native or phone real-machine runs.

After reply language was added on 2026-11-11, the promoted SAB01-SAB03 passed on macOS Electron (3/3), evidence: `packages/desktop/.e2e-artifacts/desktop-e2e-20261111-145343-999`; SAB04 candidate passed (1/1), evidence: `packages/desktop/.e2e-artifacts/desktop-e2e-20261111-145502-885`. SAB04's pending replay must specify `E2E_PROVIDER_HTTP_MODE=replay E2E_PROVIDER_REPLAY_FIXTURE_PATH=packages/desktop/test/e2e/fixtures/upstream/common.json`. On 2026-11-11 the user confirmed promoting SAB04 after manual review: replayed 1/1 with only `common.json` and this case's fixture (`desktop-e2e-20261111-150938-754`), default replay 1/1 (`desktop-e2e-20261111-151050-649`), neither round making model requests. Before the rebase, the same change passed 4/4 on Windows native; no Linux or phone real-machine runs. Web browser acceptance: this settings-page row shows the local hint with no input box, readable without overflow in light/dark themes at 1200px and 390px.

Dynamic workflow regressions DWG-08 / DWG-23 passed (3/3), covering the automation page "workflow settings" direct jump to the new category, server default on/off, user override and restore default; evidence: `packages/desktop/.e2e-artifacts/desktop-e2e-20261106114258831-p51494-ba572ae4a4014861`. The other existing session cases that only migrated navigation entries were not fully re-run this round.
