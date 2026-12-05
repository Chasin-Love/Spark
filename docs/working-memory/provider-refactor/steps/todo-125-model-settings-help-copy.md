# Todo 125: model settings page question-mark hints and finalized copy

> 2026-09-11 in execution: write section 3 verbatim into the zh/English language packs; the 9 question marks reuse the existing Popover. Smart config placement follows Todo131; no question mark for the ID. The hints do not participate in form events and do not change model config or execution capability.

> Follow-up layout ruling (2026-09-11): [Todo131](todo-131-model-settings-smart-config-placement-and-restore.md) moves smart config and its question mark to the right of the model ID container, superseding this document's "still at the bottom" position constraint; the hint copy and question-mark interaction are unchanged, and no question mark was added to the model ID. Todo131 is pending execution and does not mean the UI has moved.

> Status: product implementation, local verification and review complete; Goal whole-batch final acceptance pending. Implementation authorized on 2026-09-11.
>
> Date: 2026-09-11

## 1. Background and implementation constraints

The user wants the model settings page to explain smart config and each config item's meaning. The existing "smart config" text uses a native `title`, whose hint is inconspicuous and whose timing is browser-controlled. This Todo adds an explicit question-mark hint entry.

**Must implement per the final rulings from this round's item-by-item discussion; no improvising, opportunistic changes or redesign. Section 3 is the finalized zh copy and must be used verbatim; no polishing, adding/removing reminders, adding examples or supplementing technical details.** English translates the same meaning, without widening promises or limits. If the copy conflicts with actual behavior, give concrete evidence and discuss with the user first; do not unilaterally change the copy or business behavior to remove the conflict.

- Only add question marks and hint popovers, keeping the existing layout, field titles, options and grouping; smart config stays at its original bottom position.
- No change to config values, defaults, smart/manual mode, override and inheritance, save/cancel, model capabilities or model selection behavior.
- No change to Schema, protocol, persistence files, data tables, built-in recommended config, refresh or push mechanisms; the copy describes existing functionality and does not authorize redoing functionality.
- No confirmation dialogs, extra reminders after switching, tutorials, examples, link entries or other unconfirmed product elements.
- This Todo's explicit rulings take precedence over earlier sketches and proposals in the conversation. Out-of-scope requirements are discussed first; no opportunistic fixes of other problems.

## 2. Confirmed position and interaction

- Except the model ID, add one question-mark icon after each field or group title listed in section 3. The `ⓘ` in the text only marks the help entry position; the actual icon is a question mark.
- When a title has multiple options under it, share the one question mark after the title, explaining item by item in the same hint; do not repeat question marks next to options.
- No question mark and no hint for the model ID.
- On desktop, hovering the question mark shows it immediately, not using the native `title` delayed hint; on phone, tapping the question mark shows it.
- The question mark supports keyboard focus viewing; clicking it only opens the hint, not toggling adjacent switches or options, and not submitting the form.
- The hint uses the existing design spec and component style, covering desktop, phone Web, zh/English and light/dark themes; do not move original controls or redo the form layout.
- The original smart config `title` is replaced by the new hint entry, avoiding two different copies appearing at once.

```text
existing field or group title + question mark
                     |
          hover / keyboard focus / phone tap
                     |
              show the hint of that title
                     |
         only affects hint visibility, does not modify the config draft

form bottom: original smart config switch + original text + question mark
```

## 3. Final zh copy (implement verbatim)

### 模型 ID

不加问号。

### 上下文窗口 ⓘ

> 模型一次可处理的上下文容量，单位为 Token。Spark 会据此管理上下文。
> 请勿超过模型的实际上限。

### 最大输出 Token ⓘ

> 单次模型请求允许生成的最大 Token 数。
> 请勿超过模型的实际上限。

### 输入类型 ⓘ

> 设置模型能够接收的内容类型：
>
> - **文本**：接收文本内容，为必选项。
> - **图片**：接收图片内容。
> - **视频**：接收视频内容。
> - **PDF**：直接接收 PDF 文档。

### 输出类型 ⓘ

> 模型生成回复的内容类型。目前不支持文本以外的其他选项。

### 模型能力 ⓘ

> - **结构化输出**：支持通过 JSON Schema 约束模型输出的字段、类型和结构。
> - **原生联网搜索**：支持使用模型接口内置的联网搜索能力。
> - **对话中系统消息**：支持在对话中途插入系统指令。
>
> 请勿勾选模型不支持的能力。

### 推理档位（从低到高）ⓘ

> 设置聊天时可选择的推理档位，**必须按推理强度从低到高排列**。
> 请勿配置模型不支持的推理档位。

### 推理参数映射 ⓘ

> 使用 CEL 表达式，将当前推理档位 `reasoningLevel` 映射为模型接口的请求字段。表达式返回的 JSON 对象会合并到实际发送的请求体中。

### 高级设置 ⓘ

> **MFJS 工具 Schema**：启用 Moonshot Flavored JSON Schema（Moonshot 的 JSON Schema 格式）兼容处理，常用于 Moonshot 的 Kimi 模型接口。仅在模型接口要求该格式时开启。

### 智能配置 ⓘ

> 根据模型 ID、Base URL 和 API 格式，为您智能匹配推荐配置。Spark 会持续更新推荐配置，并自动同步给您。
> 如果手动修改某项配置，该项将转为手动管理，不再跟随推荐更新；其他配置仍由智能配置管理。

## 4. Withdrawn or clarified proposals (must not be reintroduced)

- Do not move the smart config switch; the early top-position sketch has been corrected.
- The model ID is the explicit exception to "question marks on all titles".
- Input types do not state file size, page count or other attachment limits, and no supplements like "the above are Spark's limits...".
- Reasoning tiers stay low-to-high. The user explicitly confirmed the earlier "high-to-low" was a slip; display, storage and top-tier selection logic are not reversed.
- Reasoning tiers do not say "names and counts are customizable"; the reasoning parameter mapping gets no examples, conversion diagrams or extra interface-requirement reminders.
- Do not mechanically add "please do not exceed..." or similar reminders to all hints. Only the concrete sentences confirmed in section 3 are kept.
- Uniformly use the finalized "model", not switching back to phrasings like "model service"; smart config uses Base URL and API format wording consistent with the settings page.
- No absolute guarantees like "always most accurate", and no appended behavior description of turning smart config off/on again; those behaviors are not changed this time.
- No new options the current page does not have, like audio or tool calling.

## 5. Implementation entries and acceptance

Reference existing files; follow the latest baseline when implementing:

- `packages/ui/src/settings/model-provider-section/ProviderModelMetadataDialog.tsx`: form title and bottom layout.
- `packages/ui/src/settings/model-provider-section/ProviderModelMetadataDialogActions.tsx`: smart config text and the existing `title`.
- `packages/ui/src/settings/model-provider-section/ProviderModelSettingsGroups.tsx`: reasoning settings and advanced settings.
- `packages/ui/src/ControlHintTooltip.tsx` and the existing Tooltip/Popover components: reuse existing styles and components, not globally changing other hints' behavior.
- `packages/ui/src/i18n/locales/zh-CN.ts`, `en-US.ts`: the finalized copy and equivalent English translation.

After implementation is authorized, first read `DESIGN.md`, following repo spec, test-first and architecture gate rules; this Todo serves as the implementation spec within this Working Memory item.

- [ ] zh checked verbatim against section 3; English has no omissions and no added meaning.
- [ ] the model ID has no help entry; the other 9 titles have one each; grouped options do not repeat question marks; smart config position unchanged.
- [ ] E2E verifies desktop hover shows immediately, keyboard viewing, phone tap display; popover close and switch-viewing work, with no duplicate native hints.
- [ ] actually clicking the help entry does not trigger switches, modify drafts or save; the original form edit, save and cancel behaviors are unchanged.
- [ ] light/dark themes, zh/English, desktop and phone sizes all read completely; long copy is not clipped by the popup scroll container or overflowing the viewport.
- [ ] complete affected checks, `pnpm typecheck`, `pnpm lint` and the corresponding E2E; record verification results honestly; unexecuted ones must not be marked passed.

## 6. This round's persisted result

Implemented 9 question marks, excluding the model ID; smart config placement follows Todo131. Reused the existing Popover/Button and language packs, rendering only the finalized copy's bold, inline code and lists, accepting no HTML or user input. The zh 9 items' verbatim unit tests and the English semantic re-review are complete; the old native title copy is deleted.

Real Hook/component browser-verified desktop hover, keyboard focus, phone tap, Escape close and hint switching; checked each popover is fully in viewport and no draft modification or writes happened. 390 zh light / 1200 English dark pass; screenshots re-reviewed for English typography and narrow-screen geometry; the Linux zh font library is missing, so **zh glyph visual acceptance cannot be claimed passed**. The hints add no model capability, config or execution logic; shared-host/message flow unchanged. Root typecheck, lint (0 errors/41 warnings) and architecture (0 violations) pass; 60 related unit tests pass. Browser interaction is not real phone Host joint debugging; final whole-batch/real-machine limits are managed by the execution ledger.

# Final related regression supplement

The help button must not be embedded inside an input field's label; the title associates with the input via htmlFor/id, and the help button is an independent same-row control that must not steal the input's label or focus. A multi-tier group title is not a single input label. This correction does not change the help copy, state or save behavior.
