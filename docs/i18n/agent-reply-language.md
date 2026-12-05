# Agent Reply Language (Behavior Setting)

## Behavior

- In Settings › Behavior & Tools › Reply Language, the user enters a language (free text, for example `简体中文`, `English`, `Português (Brasil)`). The Agent main thread replies in that language.
- Left empty (default), nothing is announced and the model follows the conversation language. The UI language ([UI locales](ui-locales.md)) does not affect the reply language.
- The language does not go into the system prompt. It is a `language` input attachment, appended only when the value changes. The system prefix stays the same, so the prompt cache is not invalidated.
- Changing the setting in the middle of a turn takes effect the next time input attachments are collected (after a full tool batch, or at the next input).
- After the setting is cleared, if the most recent announcement was a language, one clear announcement is appended so the model goes back to following the user language.
- After compaction, the most recent language announcement is restated; when the most recent one is a clear announcement, it is not restated.
- Non-main threads such as subagents and workflow actors do not receive language announcements.
- Session titles and goal summary titles are generated in the language of the most recent announcement; when history has no language announcement or the most recent one is a clear announcement, they follow the user language.

## Setting Entry

- Location: Settings › Behavior & Tools, first row of the second group. A single-line input, at most 256 characters (`REPLY_LANGUAGE_MAX_LENGTH`).
- Saved on blur or Enter; Enter during IME composition does not submit. Esc restores the saved value. Leading and trailing spaces are trimmed before saving; no request is sent if the value did not change; an empty value means clear, and the field is deleted from `setting.json`.
- Save failure: show a toast, and the input restores the saved value.
- Only Desktop local shows the input. Web remote control (including phone) shows a "set this on the local machine" hint and does not initiate writes.

## Single Source and Pull Timing

Each window has its own Local Host ([runtime boundaries](../agents/runtime-boundaries.md)). The value is held by Main and pushed to the Hosts of all windows; otherwise only the window that initiated the save would get the new value.

```text
Settings input ──blur / Enter──► platform.setReplyLanguage(raw)（IPC spark:set-reply-language）
Main.applyReplyLanguage
   1. value = raw.trim() || null
   2. Write setting.json（mainSettingService.update；settings schema validation ≤256; null deletes the field;
      file lock serializes writes with each Host）。Invalid or write failure → thrown to the settings page, memory unchanged
   3. currentReplyLanguage = value（the only source of the live value）
   4. reply-language-changed ──► memory of every window's Local Host
   5. settings-changed ──► every window refreshes its settings snapshot
Main startup: read the initial value from setting.json before spawning any Host
New Host: InitLocal carries the value at that time; later changes go through the same port as InitLocal and arrive in order

CLI main thread collectInputAttachments (takes out guide at turn start / after a full tool batch / after a plain-text reply)
   ├─ session/readReplyLanguage（CLI→Host reverse request, Host answers synchronously from memory with no IO）
   │  sent concurrently with the current environment read; timeout 2s
   ├─ string → escape, then apply the body template; append only if different from the most recent language announcement in history
   ├─ null (not set) → append a clear announcement when the most recent one is a language announcement; send nothing when there is no announcement or it is already cleared
   └─ read failure (timeout, disconnect, cancel, validation failure) → result unknown, skip, announced language unchanged
```

- Two saves in a row: the write queue of `mainSettingService` completes them in order, and memory ends up equal to the latter value.
- Cold restart: the Host first gets the value from InitLocal and then spawns the CLI, so the CLI never reads "not loaded yet" and wrongly sends a clear announcement.
- The Host does not push language changes to the CLI. Only a running session pulls; idle sessions, dormant sessions and idle CLI processes do not read.
- "What has already been announced" is read from history only, so cold recovery needs no extra state.
- `SPARK_CLIENT_LANGUAGE` (injected at spawn, used for `X-Client-Language`) follows the UI language and is unrelated to the reply language.

## Host 应答

| Host | Answer | Basis |
| -------------------------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------ |
| Desktop local Window Host (including phone to local workspace, local Bot, automation, Off-Peak) | Value in Host memory or `null` | Pushed by Main via InitLocal and `reply-language-changed` |
| R3 SSH/WSL/Docker Source Server daemon | `{ language: null }` | The settings page writes only the local `setting.json`; the remote reading its own file would disagree with the settings page (the Memory switch had the same problem), not supported yet |
| Web + Server | `{ language: null }` | Web has no input |
| Legacy desktop-attached stdio remote | `{ language: null }` | Same as above |

Dependency injection: only the Desktop Host injects `resolveReplyLanguage` into `createLocalServices`, and `zcodeAgentService` uses it to answer.
A Host without the injection always answers `null` and does not read `setting.json`.

## Protocol

`session/readReplyLanguage`（`packages/shared/src/zcode-protocol/index.ts`）：

- Params: `{ sessionId }`, `.strict()`. `sessionId` is used only for trace and logs.
- Result: `{ language: string | null }`, `.strict()`. A string is non-empty after trimming leading and trailing spaces, at most 256 characters. `null` means not set.
- Timeout: `SPARK_REPLY_LANGUAGE_REQUEST_TIMEOUT_MS = 2_000`.
- The Host handles it before the workspace routing guard: the value is Host-level and not routed by workspace; placed after the guard, a CLI serving multiple workspaces would be wrongly rejected.

The method lives in the legacy protocol file: CLI→Host reverse requests (such as `subagents/readRuntimeConfig`, `session/requestRuntimePreferences`) exist only at this layer; it reads Host settings and is not a chat capability, so it is not bound by the [Spark Protocol](../zcode-protocol.md) rule "the legacy protocol does not carry new chat capabilities".

## CLI Announcement

Body (visible to the provider, English; `<Language>` is the escaped setting value):

```text
# Language
Always respond in <Language>. Use <Language> for all explanations, comments, and communications with the user. Technical terms and code identifiers should remain in their original form.
Maintain full orthographic correctness for <Language>, including all required diacritical marks, accents, and special characters. Never substitute accented characters with their ASCII equivalents (e.g., never write "nao" for "não", "fur" for "für", or "loeschen" for "löschen").
```

- Escaping: before inserting into the body, convert `&`, `<`, `>` to `&amp;`, `&lt;`, `&gt;`, and convert control characters (`\x00-\x1f`, `\x7f-\x9f`, `\u2028`, `\u2029`) to `&#N;`. User input must not break the `<system-reminder>` tag, nor insert extra paragraphs via line breaks. Quotes are not escaped.
- Source name `language`, a persisted system reminder; goes through mid-conversation system when MCS is supported, otherwise a user-side `<system-reminder>`.
- Order: environment → model → output_style_instructions → language. The announcement gating is the same as environment and model (when the context has `env_info`), and only for `main_turn`; pulling looks only at `main_turn` and whether the port is injected.
- Clear announcement body: `The language preference was cleared. Match the user's language.`. Sent only when the Host answers `null` and the most recent `language` announcement is a language.
- A read failure is not treated as a clear: failures are transient, and treating one as a clear would announce again when the next read succeeds, flipping the same value back and forth and making the prefix unstable.
- Compaction attachment: when the retained segment already has `language`, do not restate; otherwise restate the most recent one before compact; when the most recent one is a clear announcement, do not restate.
- Context composition dry-run does not pull (no IO), so it undercounts one pending language announcement.
- Title: parse `<Language>` back from the body of the most recent `language` announcement by the template, and rebuild the body with it; it is valid only if it equals the original body character for character (attachment metadata has only the source name and does not store the language separately). When valid, replace the rule `Use the user's primary language.` with `Write the title in <Language>. Keep technical terms and code identifiers in their original form.`. Session titles and goal summary titles use the same rule. When the most recent one is a clear announcement or history has no announcement, keep the original rule.
- The title is not read from the Host, only from history, so it depends on scheduling timing: `shouldRefreshBeforeModelRequest()` on the protocol path is always `true`, and the first-turn session title is deferred until the first turn ends, by which time the first-turn announcement is already in history. The title of the first `/goal` turn is not deferred and runs at the same time as the first collection, so it may be generated under the original rule.
- TUI and headless have no Host, do not inject the pull port, and send no announcement; the TUI `/language` (alias of `/locale`) is unchanged.

## Failure and Compatibility

- A pull failure (timeout, cancel, disconnect, `-32601`, result validation failure) only skips this announcement and does not affect the current turn; the next collection pulls again. Failed results are not cached.
- The CLI and Host ship in the same version, so there is no version mismatch, and a production Host always answers this request. A test double that answers only some reverse requests must answer it (returning `{ language: null }`), otherwise every collection waits out the full timeout.
- An old CLI resuming a session that carries a `language` announcement: the unknown source is handled by the existing rules of the old version.

## Known Limitations

- R3 remote and Web + Server are not supported yet, and the model replies in the conversation language. Later, the setting can be synced to the remote Host memory the way the dynamic workflow user mode does it, with the CLI still pulling.
- All sessions on the same Desktop share one reply language; when a phone connects to the local workspace, the Desktop setting is used.
- Hand-editing `replyLanguage` in `setting.json` requires an App restart to take effect: the live value comes only from Main memory.

## Verification

- CLI: `apps/spark-cli/packages/core/tests/runtime-context-announcements.test.ts` (first announcement, no repeat, re-read after tool batch, skip on failure, `null` clear, subagent does not read, order, escaping, parse-back round trip, compaction restate and no restate on clear, title rule); `apps/spark-cli/packages/bootstrap/tests/reply-language-reader.test.ts` (request params and timeout, `null` mapping, errors thrown to core as is).
- E2E: `packages/desktop/test/e2e/conversation-session/context/conversation-session-reply-language.test.ts` (RL01–RL09, once each for the non-MCS and MCS projections), setting entry see `packages/desktop/test/e2e/settings/agent/settings-agent-behavior-reply-language.test.ts` (SAB04); both promoted to formal. RL is under `conversation-session/**` and runs with the CI conversation-session list; SAB04 is not in the CI list; neither has Docker admission. The promoted `settings/agent/settings-agent-behavior.test.ts` (SAB01/SAB03) also covers this row's classification list and layout.
- Web remote control: browser acceptance, confirm the local-machine hint is shown (light and dark themes).
