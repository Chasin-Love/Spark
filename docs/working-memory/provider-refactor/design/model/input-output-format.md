# Model input and output formats

## Status

- This document is the target fact spec for Model input and output formats in the Provider Refactor.
- Change layers: `option-source + validation + persistence + commit-effect`.
- This document supersedes the `modalities` array of the earlier design, the flat `supportsImages` / `supportsPdf` /
  `supportsVideo`, and the Runtime's separate media capability projection.

## The single fact structure

Config, Registry, Model, Runtime and the cross-process protocol share the same field names and nested structure:

```ts
interface ModelInputFormat {
  support_text: boolean;
  support_image: boolean;
  support_video: boolean;
  support_audio: boolean;
  support_pdf: boolean;
}

interface ModelOutputFormat {
  support_text: boolean;
}

interface ModelProperties {
  input_format: ModelInputFormat;
  output_format: ModelOutputFormat;
  // 其他既有 Model Properties 保持原有职责。
}
```

These snake_case names are the real Schema names, are not converted to camelCase in the Runtime, and are not projected into another set of
`supports*` fields.

## Config Rule and Overlay

Spark Built-in Model Config Rules and Personal Model Config Rules use the same structure. A Rule may declare only
the leaf fields to override; nested fields overlay leaf by leaf, and Personal rules are appended after Built-in rules:

```text
Spark Built-in Model Config Rules ─┐
                                    ├─ resolve against Effective Provider Config
Personal Model Config Rules ────────┘
                                              |
                                              v
                                  Effective Model Config
```

Three-state semantics of a leaf field in a Rule:

```text
undefined -> 本层没有意见
false     -> 本层明确关闭
true      -> 本层明确开启
null      -> 显式清除；若最终仍缺失则完整性校验失败
```

Built-in generic rules provide complete default facts, and specific model rules store only the differences. The Effective Model Config must form a complete
`input_format` and `output_format`, and the Registry does not accept a Model with a missing leaf field.

### Boundary between a sparse Rule and complete execution facts

A Rule's `undefined/null` only expresses an Overlay instruction, and is not a third value of a Model Property:

```text
Sparse Built-in / Personal Rule
          |
          | resolve + validateComplete
          v
Effective Model Config
          |
          v
Registry / Protocol / Active Model / Runtime / Adapter
└─ support_* 只能是 true 或 false
```

After the completeness check succeeds, `properties?`, `input_format?`, optional `support_*` or "capability unknown" (能力 unknown) may no longer keep propagating
downstream. A missing field is a Config error, and must not be filled in by the Registry, Protocol Mapper, Settings Draft, Runtime or Adapter
through `?? true` / `?? false`. The Model type published by the Registry must express this completeness statically, so downstream needs no repeated
`requireCompleteProperties()` or a compatibility branch of "send Properties only when fields are complete".

This does not affect the `unknown` of Account availability, the TypeScript `unknown` used for open JSON values, nor does it cancel
the sparse override of Personal Rules. The one-time legacy importer may only convert format facts the old file explicitly expressed into Personal Rules;
fields the old file did not declare get no Override and keep inheriting the Built-in generic Rule. The importer cannot add migration-specific defaults, and cannot guess capabilities by
Catalog, modelId, Provider type or Endpoint; if it is still incomplete after the Overlay, the migration fails.

`validateComplete()` produces completeness diagnostics for the Settings Preview; before publishing, the Registry must also pass a type-narrowing
`requireComplete` boundary. A successful result has complete Properties in the static type, and a failed candidate stays only in Settings/diagnostics
and cannot enter the Registry. The function name may be decided by the implementation, but the validated result must not keep being expressed by the same sparse `ModelConfig` type.

Do not add `modalitiesConfigured`. The `modalities.input/output` in previously released old configs may only be converted by a one-time legacy
importer; the unreleased intermediate flat format of `supportsImages` / `supportsPdf` / `supportsVideo` is not accepted as a compatibility input of the new
Provider Config.

## Model and Runtime

```text
Effective Model Config
        |
        v
ModelFactory
        |
        v
Active Model.properties
        |
        +--> Core 输入检查 / 媒体投影
        +--> Compact / Memory / Child Agent
        +--> Adapter 请求检查与协议编码
```

ModelFactory pins the complete Properties of the Effective Model Config into an immutable Active Model. Normal requests,
Compact, Memory, sub-Agents and idle turns all read this turn's Active Model's
`properties.input_format`, and do not infer again from the Session default config, the Catalog or modelId.

When an async chain needs to freeze this turn's facts, it should hold the Active Model first; when it cannot hold the execution object, it saves an immutable
`properties` snapshot of the same structure. The snapshot only freezes the lifecycle, and produces no new domain fields.

The following migration-period concepts are not part of the target architecture:

- `ModelInputMediaCapabilities`；
- The Runtime Config's `modelInputMediaCapabilities`;
- The Turn's flat media capability fields;
- The `inputMediaCapabilities` map in the AI SDK Registry kept by `providerId/modelId`;
- Runtime helpers that fill in the input format from the Catalog, Provider type, URL or a concrete modelId.

The Adapter's protocol implementation capability is still a separate constraint. For example `support_video` means the model accepts Video, and does not mean any
Adapter can already encode Video; a real request must satisfy both the Model Property and the target Adapter's implementation boundary.

## Format boundary

| Format | Config / Model / Runtime | Settings page | Execution behavior this round |
| ----------- | ------------------------ | ------------------ | ---------------------------------------------- |
| Text input  | supported | fixed display, cannot be turned off | takes part in request checks |
| Image input | supported | switchable | takes part in the existing media checks and encoding |
| Video input | supported | switchable | takes part in the existing media checks; still bound by Adapter encoding constraints |
| Audio input | supported | not shown | no new content block projection, attachment entry or Provider encoding this round |
| PDF input   | supported | switchable | takes part in the existing media checks and encoding |
| Text output | supported | fixed display, cannot be turned off | the only output format for now |

This round adds no Image, Video, Audio or PDF output fields.

## Settings page and protocol

The settings page draft maintains `input_format` / `output_format` directly. The visible controls only modify Text, Image, Video and PDF; when saving
any other field or toggling a visible format, the hidden Audio must be kept as is. The saved result forms a sparse Personal
Model Config Rule, and untouched hidden fields should not be written as override values.

The Draft is initialized from the complete Effective Properties returned by the Service. The settings page cannot fill in
Text=`true` or other formats=`false` by itself because a field is missing; an incomplete Config should be shown as an authoritative validation problem.

Cross-process model info transmits the same nested Properties, and no longer transmits the flat `supportsImages` / `supportsPdf` /
`supportsVideo`. An ordinarily selectable Model Option must carry complete Properties; non-selectable diagnostics such as conflicts use an explicit state
branch, and cannot use `properties = undefined` to imply unknown capability. Serialization is transport behavior and forms no second copy of capability facts.

The existing Vision marker is only a display projection of a Model Property, and takes no part in Registry admission, Runtime decisions, model selection
or persistence authority. Provider Settings is the only format editing entry; the conversation toolbar, automations, Subagent and Repo Wiki
keep reading model facts only.

## Client and state boundary

- Desktop, Web and the phone settings page use the same Service contract.
- This round does not change the Provider Config authority relationship of local / remote Environments.
- This round does not change desktop continuous, mobile replayable, the task queue, owner / lease or recovery semantics.
- A Config update only affects Models created later; an already created Active Model stays immutable.

## Impact summary

| Level | Relation | Reason |
| -------------- | ----------------------------------------- | ------------------------------------------ |
| must-inspect   | Provider Config / Model Rules -> Registry | authoritative entry of the new Schema and completeness check |
| must-inspect   | Registry -> ModelFactory -> Active Model  | Properties must be pinned as is and cannot be re-inferred |
| must-inspect   | Active Model -> Core / Adapter            | execution consumers after the Runtime capability copies are removed |
| must-inspect   | Provider Settings -> Personal Model Rules | visible field edits and hidden field preservation |
| should-inspect | Model option protocol / remote runtime    | the same nested structure is used across processes |
| invariant-only | Queue / replay / workspace identity       | this round must not change existing state and recovery semantics |

## Acceptance cases

1. A Built-in complete rule and a Personal sparse rule merge leaf by leaf, and Personal overrides only the formats it explicitly declares.
2. When an Effective Model lacks any required format leaf, the Registry completeness check fails.
3. A Model created by the Registry holds the Effective Properties as is; a config update does not modify an already created Model.
4. Normal requests, Compact, Memory, sub-Agents and idle models all read this turn's Model Properties, and do not inherit another model's
   media facts.
5. Allow and reject for Image, PDF and Video are consistent across the generate/stream chains; Video cannot bypass the Adapter encoding limits.
6. An Audio field can be overlaid, saved, transmitted and read, but produces no unimplemented Audio request.
7. The settings page shows Text/Image/Video/PDF input and Text output; after editing, the hidden Audio stays unchanged.
8. Legacy `modalities` is converted by the importer only when the old file explicitly provides it; the official Config Schema rejects the old flat fields,
   and the importer does not guess defaults for missing facts.
9. The local and remote protocols carry the same Properties; desktop continuous and mobile replayable behavior is unchanged.
10. After the Effective Config, all `support_*` are required booleans; UI, Protocol, Runtime and Adapter have no
    optional capability or `?? true/false` fallback.
