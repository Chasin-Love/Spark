# M5: v4 session composer restore (input-area capability consolidation)

## Goal

Restore the v4 SessionPane input area from M3's vertical-slice bare textarea to the old UI's full capabilities:
Lexical editor, mode selection, model selector, thinking depth, context usage, the send-key state machine, and the `/` candidate panel.

## Old/new boundary (hard constraint: reuse the old UI, write the logic new)

| Layer | Source | Notes |
| --- | --- | --- |
| `LexicalChatInput` (packages/ui/src/LexicalChatInput.tsx) | restored as-is from `b44d4a87a^` | its provider reads the surviving `v4/activeTaskProvider`; `ChatComposerPasteEvent` is consolidated in this file; the `enableMentionPanel` switch is kept; slash commands read the CLI workspace catalog |
| `ChatPromptEditor` / `ChatPromptActionMenu` / `usePromptEditorDragState` (packages/ui/src/prompt-editor/) | restored as-is | pure props display shells; the `onSubmit` return-value pass-through (false = keep draft) is the only behavior adaptation |
| `CatalogSlashCommandPlugin` (packages/ui/src/prompt-editor/) | early migration component, now deleted | the host static command-catalog channel is retired; only the `SlashCommandPlugin` reading the CLI workspace slash catalog remains |
| `V4ComposerToolbar` (packages/ui/src/v4/composer/) | newly written wiring | reuses the ModelConfigSelect / ChatModeSwitchControl / ThoughtLevelCycleControl / ChatContextUsage display components; current values read v4 `snapshot.config` / `snapshot.usage`; the write path is v4 commands |
| `ConversationComposer` (packages/ui/src/v4/) | fully rewritten | send-key state machine + held choice + Stop + dock layout |

## Data-plane wiring

- Model/thinking depth → `switchModelConfig`. The toolbar only raises semantic events
  `onSelectModel(providerId, modelId)` / `onSelectThought(thought)` (value decoded via
  `decodeCustomModelValue`); **command parameters are filled in by SessionPane from snapshotRef (the latest projection)**
  - a memoized child's config prop lags the projection by one beat during rapid consecutive operations; CAS staleness is bounded-retried with
  `ack.revisionAtDecision` (the revision race of consecutive "switch model → switch thinking depth").
- Mode selection → **new additive command `switchCollaborationMode`** (mode in build/edit/plan/yolo, CAS):
  - CLI handler (`commands/handlers/model-config.ts`): `app.getMode()` snapshot → `app.setMode(mode)` →
    `runtime.emitModeChanged` (a new core method, emitting `SessionModeChanged(source=command)`;
    `app.setMode` itself produces no event).
  - Projection: `onSessionModeChanged` → `config.mode` (an additive field, default `"build"`, not breaking old frames).
    The plan-tool path's (enterPlanMode/exitPlanMode) SessionModeChanged is likewise consumed, and the UI follows.
- context usage → `snapshot.usage.contextWindow` (an existing field, projected on ModelComplete),
  the UI reuses ChatContextUsage (`{used: usedTokens, size: maxTokens}`).
- The model catalog (selector options) belongs to the config plane: for now read through surviving services (`useModelProviders` +
  `useToolbarConfigOptions(workspacePath, null)`), **end of life = the config plane going v4**.
- Send-key state machine (aligned with the old ChatViewComposer): running + empty draft → Stop (v4 `stop` command,
  moved from the header into the composer); running + non-empty draft → "add to queue"; held (inputRouting.mode=choice) →
  clear/keep two buttons (M4 testid contract unchanged); pending → spinner; a failed send keeps the draft.

## e2e contract

- `TID_V4_COMPOSER_INPUT` becomes a Lexical contenteditable: `setInputValueByTestIdDom`
  gains a `__zcodeLexicalInputE2E` bridge branch (driving the real editor state; a Lexical update
  commits only after a microtask, so writes use poll confirmation); spec assertion semantics unchanged.
- Radix control driving: a controlled DropdownMenu is triggered with a real WebDriver click (element.click()
  does not include pointerdown); a Radix SelectItem confirmation synthesized as a pointer gesture is ignored, so everything goes through
  the "focus item + Enter" keyboard path (the `selectRadixOption` helper) + menu-closed verification.
- Observability: with production renderer logging off, v4 command ack summaries are written to the
  `window.__zcodeV4CommandAcksE2E` bounded ring buffer (`v4/commandAckObservability.ts`),
  automatically attached to spec failure messages.
- The M4 debug form (4 testids including v4-model-provider-input) is retired; the `switchV4Model` helper is adapted to
  drive `TID_CHAT_MODEL_SELECT_*` / `TID_CHAT_THOUGHT_LEVEL_SELECT_*` (the real selectors).
- New `TID_CHAT_MODE_SELECT_TRIGGER/ITEM` (mode-selection e2e anchors); the `TID_V4_MODEL_CONFIG`
  anchor is extended with data-mode / data-usage-used / data-usage-max.
- New spec: `conversation-session-v4-composer-toolbar.test.ts` (slash panel appears/filters/selects,
  model selector switching to secondary, mode-switch projection, non-zero usage projection).

## Not this round (entries kept, props switches off)

mention/@/# panels, attachment picking/drag/paste, prompt-history persistence - opened once the v4 data plane is ready
（`showMentionButton` / `attachmentAction` / `enableExternalFileDrop` / `enableMentionPanel` / `onPaste`）。
Also: during draft, the projected `config.mode` initial value is fixed at `"build"`; when the persisted preference is not build, the first
SessionModeChanged governs (TODO M6: a revision-free seed channel for the draft phase).
