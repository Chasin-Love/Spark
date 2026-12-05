# Session Title Generation

## Background

Spark currently, when first persisting a session, directly truncates the user input to get `session.title`. This title is stable and cheap, but is not readable enough for long prompts, requests carrying context, mixed Chinese/English input and file attachment scenarios.

Core constraints:

- The user title and the AI title are separate, a manual user title always takes priority, the AI title is enhancement metadata, and at most one is generated per session.
- After the first real user message of the root session, generate the title asynchronously and write it back to the session metadata.
- Title generation is a low-risk sidecar capability, must not affect the main agent loop, must not overwrite a user's explicit naming, and must go into the database and the session event, so that the local TUI's session list, resume and debug can reuse it.

## Goals

1. Only after the first real user message of a local TUI root interactive session completes, automatically generate a more readable title.
2. Title generation uses `ModelRole.Lite`. If `model.lite` is not configured, the current default/main model must be used, and it must not error or force the user to configure a second model.
3. Title generation by default disables the thinking/reasoning control fields inherited from the main session, to avoid a short sidecar request slowing down or wasting output budget by following the high/max thinking tier.
4. An AI generated title can only overwrite a default/first-input title, and cannot overwrite an already generated AI title or a user custom title.
5. The title result is written to `SessionStorePort`, and persisted by the SQLite adapter.
6. A title update emits an observable session event, containing traceId/sessionId/turnId/modelRef/source.
7. When generation fails, times out, is unparsable, or the model attempt returns invalid content, the current title is kept, and the main turn is not affected.

## Non-goals

- No new environment variable. Whether to enable, the timeout and the model selection go through runtime config/session config.
- No automatic renaming of child session, subagent session, workflow child or fork session.
- Title generation is not made a tool, and calling tools is not allowed.
- No direct access to the model or the database in the TUI layer; the TUI is only responsible for enabling the runtime config, and consuming the session projection/list/event.
- Title generation is not enabled by default for the Spark app-server, headless `--prompt`, or SDK/test hosts. They trigger it only when `runtimeConfig.titleGeneration` is passed explicitly.
- The manual `/rename` command is not implemented in the first version, but the database and port must keep non-overwritable semantics for the `custom` title.

## Data contract

`SessionInfo` adds optional title metadata:

```ts
type SessionTitleSource = "default" | "first_input" | "generated" | "custom";

interface SessionInfo {
  title: string;
  titleSource?: SessionTitleSource;
  titleMessageID?: MessageId;
  time: {
    titleUpdated?: number;
  };
}
```

The SQLite `session` table adds:

| Field | Type | Description |
| --- | --- | --- |
| `title_source` | text not null default `first_input` | Title source. |
| `title_message_id` | text null | The user message on which the generated/set title is based. |
| `time_title_updated` | integer null | The most recent title update time. |

`SessionStorePort.updateSession` supports title CAS:

```ts
interface UpdateSessionInput {
  title?: string;
  titleSource?: SessionTitleSource;
  titleMessageID?: MessageId | null;
  expectedTitleSources?: SessionTitleSource[];
}
```

When `expectedTitleSources` is non-empty and the current `title_source` is not in the list, the adapter must no-op and return the current session. An AI title write uses `["default", "first_input"]`, so the already generated `generated` and the user custom `custom` are not overwritten by a late or repeated AI result.

## Trigger rules

Title generation is initiated by the core runtime, but must be explicitly enabled by the outer host. In the first version only the CLI TUI entry passes `runtimeConfig.titleGeneration`; headless `--prompt`, Spark app-server session, workflow child and external SDK hosts do not pass this config by default.

After being enabled the following must still hold:

1. Both `sessionStore` and `modelAdapter` exist.
2. `titleGeneration.enabled !== false`。
3. The current session is a root interactive session: no `parentSessionId`, and `taskType` is absent or `interactive`.
4. The current turn is the first real user turn in the post-resume counting sense.
5. The user prompt is not a summary, compact, rewind, hook synthetic, slash command expansion, or pure whitespace.
6. The persisted session title source is `default` or `first_input`.

The turn count of item 4 and the "already attempted" mark in runtime memory are both rebuilt on cold resume: if after compact the active history has only the summary and hidden reminders (the kept segment has no real user message), the count goes back to 0, and the mark of the new runtime is also at its initial value. So "whether already generated" is based only on the persisted source of item 6: read once before sending the request, `generated` / `custom` skip directly, and no title model request is sent; when writing back, CAS is used again to cover concurrency. The exception is the first `/goal`: it borrows the same title request to generate the goal summary title, and when the source is `generated` / `custom` it still makes the request, but the result is written only to the goal summary, not to the session title.

In the first version the async sidecar request is started after the main turn completes; it does not enter the main `TurnResult.usage`, but it emits its own model request/model complete/session title event.

## Bootstrap and entry boundary

bootstrap does no global automatic enabling. It only fills in the title model reference and provider options when `runtimeConfig.titleGeneration` already exists.

When the CLI TUI entry creates the app it passes:

```ts
runtimeConfig: {
  titleGeneration: {},
}
```

headless `--prompt` and `--target` do not pass `titleGeneration`, so they do not send an extra background model request, and do not affect the script output and exit timing. app-server sessions likewise do not pass `titleGeneration`, to avoid protocol clients receiving extra cost, events and model calls beyond one prompt; if a Spark protocol client explicitly needs titles in the future, the protocol capability and display semantics can be designed first, and then explicitly turned on.

When a test or an external host injects a custom `modelAdapter`, no title request is initiated automatically unless `runtimeConfig.titleGeneration` is passed explicitly, to avoid breaking the host's custom model call orchestration.

## Model selection

When the entry explicitly enables title generation, bootstrap generates `titleGeneration.modelRef`.

Model selection order:

1. If `model.lite` is configured, use the provider/model of `model.lite`.
2. If there is no `model.lite`, use the current default/main provider/model.
3. In both cases the `modelRef.role` in the event is `lite`, meaning the purpose of the request is a lightweight sidecar.

The provider options are aligned with the final provider/model; when `model.lite` is not configured the default/main provider options are reused. Before sending the title request a title-specific transformation is done:

- Keep the fields in endpoint, apiFormat, metadata and extra body that relate to the connection or to non-thinking behavior.
- First read the original reasoning options, then remove the `effort`, `reasoningEffort`, `reasoning_effort` inherited from the main request; it is forbidden to infer model capability back from the empty options after deletion.
- If the Anthropic namespace carries `thinking`, change it to `thinking.type = "disabled"`, and remove effort.
- The OpenAI namespace writes `reasoningEffort = "none"` only for GPT base models that explicitly support `none`; other models only remove the inherited effort, and do not forge a disable value the provider does not support.
- The OpenAI-compatible namespace disables by the existing form first: `thinking.type = "disabled"` or `enable_thinking = false`. For GLM-5.2 and GPT base models that explicitly support `none`, if the original options have only effort, it is converted to the canonical `reasoningEffort = "none"`.
- MiniMax M3, even with no reasoning options, writes the official off parameters by the existing `apiFormat`: OpenAI Chat uses `openaiCompatible.thinking.type = "disabled"`, Anthropic uses `anthropic.thinking.type = "disabled"`, and Responses uses `openai.reasoningEffort = "none"`. This only affects the title sidecar, and does not change the main request or the model tier.
- Models with no safe off contract such as Kimi K3, GPT Pro/Codex and MiniMax M2.x only remove the inherited effort, and do not forge `none` or other off fields. The remaining models with no reasoning options stay as they are.

This way the main conversation can still use the thinking strength the user selected; the short requests of the shared title sidecar, such as the title and the goal summary title, do not inherit the high/max thinking of the main chain.

## Prompt and output cleaning

The system prompt requires:

- Generate a recognizable title of 3-7 words.
- When there is a `language` announcement in the history, use the language of the most recent announcement: `Write the title in <Language>. Keep technical terms and code identifiers in their original form.`; when there is no announcement or the most recent one is a clear announcement, follow the user's primary language (`Use the user's primary language.`). The session title and the goal summary title share this rule. `<Language>` is reverse-resolved from the announcement body by the template, then the body is rebuilt with it, and it is used only if it is exactly equal to the original body (the attachment metadata has only the source name); no extra read from the Host is made (see [Agent reply language](../../../../../docs/i18n/agent-reply-language.md)).
- Sentence case; keep proper nouns, file names and technical names.
- Do not output explanations, markdown, numbering, quotes or multi-line text.

Cleaning logic:

1. Remove `<think>...</think>`. This is output cleaning for compatible models that do not follow the disable field, and does not mean the request side allows inheriting thinking.
2. Parse the JSON `{ "title": "..." }` first; stay compatible with models that wrap the JSON in a complete Markdown fenced code block (language tag `json`) in the return; on failure take the first non-empty text line.
3. Remove surrounding quotes and markdown marks.
4. Collapse whitespace, and limit the maximum length.
5. An empty result, too-short noise, or only punctuation is treated as a failure.

## Events

Add `session_title_updated`:

```ts
interface SessionTitleUpdatedPayload {
  messageID?: MessageId;
  modelRef?: ModelRef;
  previousTitle: string;
  source: SessionTitleSource;
  title: string;
}
```

Title generation should also emit ordinary `model_request` / `model_complete`, with `querySource: "session_title"`, so that debug and cost analysis can see this sidecar request.

## Error handling

- A model request failure, timeout, cancellation, empty content or CAS failure does not affect the main turn.
- The runtime only writes structured warn/debug logs, and does not flood the user with a visible assistant message.
- A CAS failure is not an error, and is recorded as `session_title_generation.skipped`, with the reason `title_source_changed`.

## Tests

Minimum coverage:

- The SQLite migration gives old sessions the default `first_input`.
- `createSession` writes `title_source`, and `updateSession` can update the generated title.
- The generated title CAS cannot overwrite a custom title, and cannot overwrite an existing generated title.
- After a session with an already generated title goes through compact and cold resume and then sends a message, no title model request is sent again, and the title stays unchanged.
- When `model.lite` is not configured, the title request uses the main provider/model and the role is `lite`.
- When `model.lite` is configured, the title request uses the lite provider/model.
- The title request cleans the inherited thinking/reasoning provider options; the main request still keeps the original provider options.
- When the title model fails the main turn still succeeds, and the session title keeps the first-input fallback.
- After the TUI explicitly enables it, the first turn of a root interactive triggers it, and child/fork/workflow/subagent do not trigger it.
- headless prompt and the Spark app-server do not pass `titleGeneration` by default, and do not trigger a title model request.
