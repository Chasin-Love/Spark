# User onboarding telemetry Spec

Date: 2026-09-18. Status: onboarding components and the common reporting pipeline are wired in; real client and receiver acceptance is still pending manual verification.

## Goals and events

Record each full onboarding exposure and the choices made at its end, reusing the common business telemetry pipeline.

| Event    | element_name      | event_region   | event_type | event_text                                 |
| -------- | ----------------- | -------------- | ---------- | ------------------------------------------ |
| Onboarding exposure | onboarding_expose | app.onboarding | expose     | empty string |
| Onboarding end | onboarding_end    | app.onboarding | ck         | localized label of the button copy or close entry at the time of the action, required |

The telemetry table's `event_element` corresponds to the existing request field `element_name`, and the call parameter is `elementName`; no synonymous field is added. The end event's event_text must use the button copy the user saw at click time, reusing the same i18n translation result as the button, never hardcoding Chinese, English or a translation key; capture it together with the selection snapshot, so a language switch during async save cannot cause inconsistency. The fixed English exit_action is authoritative for operation type statistics.

The close entry is an icon button; event_text reuses the `occupationOnboarding.close` translation of its title / aria-label: currently "退出引导" in Chinese and "Exit onboarding" in English. Esc and the onboarding shortcut's active collapse also use the same close label; do not pass an empty string or a key name.

- First automatic display, later clicks on "引导" (Onboarding) in settings, manual opening via the shortcut, and re-automatic display under the existing rules each report one exposure when onboarding actually becomes visible; not limited to first app use. Async determination, prefilling, re-renders, step switches and back navigation do not repeat exposure. Explicitly reopening after close counts as a new one; clicking the entry without actual display reports no exposure.
- On the third page, clicking start-using or skip, after preferences save successfully and onboarding ends, reports end once. The selection snapshot is captured at click time; choices must not be reconstructed from saved conservative defaults or the local record.
- A failed save stays in onboarding and reports no end; a successful retry reports only once. A failed local record append does not affect an already-successful end event.
- Currently, skipping on the first two pages only advances to the next page and does not trigger end; a skipped single-choice page is recorded as empty, and a user returning to reconfirm uses the new answer.
- The top-right X / Esc / onboarding shortcut collapse all report end with exit_action close, carrying the selection snapshot and current step at close time; they preserve the existing semantics of quitting directly without saving settings, writing no record and not marking completion. The report is sent before exit without waiting for the network. App shutdown, crashes or non-user uninstalls must not fabricate a close.
- One onboarding session produces at most one end; start / skip / close share end dedup; the existing behavior of disabling close during save stays unchanged. The gap between exposures and ends represents samples that did not successfully receive an end event, possibly including abnormal interruption or reporting failure.
- Telemetry failure must not block onboarding or preference saving; follow the common upload retry policy, with no new business-layer duplicate retries.

```text
引导实际显示 -> expose（一次）
    -> 工作方向 -> UI 模式 -> 工作助手偏好
         跳过 ----> 下一页       |
                        start / skip：捕获选择快照
                               |
                         settings 保存
                      失败 /          \ 成功
                    留在引导           end（一次）
                                       -> 原有结束流程
任意页 X / Esc / 引导快捷键收起
    -> 捕获已有选择 + 当前步骤
    -> end(close，一次，不等待网络) -> 直接退出，不保存配置或记录
```

## event_extra_detail

The exposure event uses an empty object. The end event always contains these fields:

| Field | Logical value | Meaning |
| -------------------------------------- | -------------------- | ------------------------------------------------- |
| work_direction | enum from the table below / null | current work direction on shown pages; null if skipped and not reselected |
| ui_mode | work / code / null | office / coding; null if not shown, or skipped and not reselected |
| proactive_task_recommendations_enabled | boolean / null | proactive task recommendation checkbox state, shown only in office mode |
| workspace_memory_enabled | boolean / null | workspace memory checkbox state |
| claude_code_history_migration_selected | boolean / null | session data migration checkbox state; does not indicate migration completed |
| exit_action | start / skip / close | end entry point |
| exit_step | 1 / 2 / 3 | page at end; 3 for start / skip, any page for close |

Modes are mapped only at the telemetry boundary: internal `office -> work`, `coding -> code`; modes in settings, store or record are not renamed.

Preference fields: shown and checked is true, shown but unchecked is false, not shown is null. When coding mode or skipping the mode page hides the recommendation option, the recommendation field is null and must not count as an active opt-out. Default or prefilled checks also count toward the final state and do not indicate an active click. Clicking skip on the third page still uploads the three options' states at that moment; they are not uniformly nulled, nor does it mean the options were applied.

close also records the current selections and does not require clicking next on the current page first: for example, closing right after first entering page one uploads that page's displayed defaults/prefills or manual selections, with mode and the three preference fields null; closing on page two may upload the work direction and current mode, with not-yet-shown preferences null. Pages revisited after a visit keep this session's selections; which pages were shown must not be inferred from exit_step alone. When the user goes back and changes mode, stale preference snapshots inconsistent with the new mode must be invalidated, and preferences not shown and confirmed under the new mode are recorded as null. All of these are selection snapshots; they do not indicate successful save or activation.

**Transport format**: the existing `TelemetryEventPayload.eventExtraDetail` is `Record<string, string>`. Reuse this interface, encoding every value as a string: booleans as `"true"` / `"false"`, nulls as `"null"`, page numbers as `"1"` / `"2"` / `"3"`. Do not omit empty fields, do not pass JS undefined, and do not JSON-serialize the whole object a second time. The logical types above explain meaning; actual queries compare strings. If native boolean/null is adopted in the future, it requires a holistic evaluation and a common-interface upgrade, not a forced type conversion in this event alone.

### Work direction mapping

| Chinese copy | internal occupation | work_direction |
| ------------------ | --------------- | ---------------------------------------------- |
| 软件开发/数据/AI (software dev / data / AI) | developer | software_data_ai |
| 创业/自由职业/OPC (entrepreneurship / freelance / OPC) | independent | entrepreneurship_freelance_opc |
| 测试/运维/安全 (QA / ops / security) | infrastructure | qa_operations_security |
| 产品/项目/解决方案 (product / project / solutions) | product | product_project_solutions |
| UI/UX/视觉设计 (UI/UX / visual design) | design | ui_ux_visual_design |
| 学生/教师/科研 (student / teacher / research) | student | education_research |
| 金融/财务/咨询 (finance / accounting / consulting) | finance | finance_accounting_consulting |
| 自媒体/内容创作 (self-media / content creation) | creator | media_content_creation |
| 运营/电商/客户服务 (operations / e-commerce / customer service) | operations | business_operations_ecommerce_customer_service |
| 市场营销/品牌/公关 (marketing / brand / PR) | marketing | marketing_brand_pr |
| 法律/行政/人力资源 (legal / administration / HR) | legal | legal_administration_hr |
| 其他职业 (other occupations) | other | other |

Do not modify the internal occupation enum. Display copy or language changes must not change the reported enum. other only means an explicit choice of other occupations; it cannot substitute for unanswered.

## Common identity fields and pipeline

Both events must carry top-level `user_id` and `device_mid` through the common layer, not inside event_extra_detail.

- user_id: loaded from the common layer's current account identity; when there is no account identity, keep the empty string - never fabricate a user ID or substitute a device ID. Implementation and acceptance must verify that a logged-in user's requests carry the real account ID and that the field is still present when anonymous.
- device_mid: reuse the persistent common device identifier in telemetry-state, provided by `ensureTelemetryDeviceMid`; do not generate an onboarding-specific ID, do not reuse event_id, and do not switch to `platform.getDeviceId()`. The deviceMid in the local onboarding-record document comes from a different source than the common telemetry device identifier; do not mix them.
- Each event uses the common event ID and common context; no separate reporting interface is added.

```text
OccupationOnboarding
  -> reportAppTelemetryEvent / usePlatform
  -> IPlatformService.reportTelemetryEvent
  -> Desktop 公共 TelemetryCore
       + 当前 user_id
       + 持久化 device_mid
  -> 既有 event/report 请求
```

Request example (only relevant fields listed, identity values are placeholders):

```json
{
  "element_name": "onboarding_end",
  "event_region": "app.onboarding",
  "event_type": "ck",
  "event_text": "开始使用",
  "user_id": "<current-user-id>",
  "device_mid": "<shared-telemetry-device-id>",
  "event_extra_detail": {
    "work_direction": "product_project_solutions",
    "ui_mode": "work",
    "proactive_task_recommendations_enabled": "true",
    "workspace_memory_enabled": "true",
    "claude_code_history_migration_selected": "false",
    "exit_action": "start",
    "exit_step": "3"
  }
}
```

## Boundaries with the local record and multiple platforms

The local record's skip semantics continue to follow [引导记录 Spec](../onboarding-record-spec.md): skipping the preference page writes null, settings fall back to conservative defaults. This event records the choices the user saw at end time; the two serve different purposes, and the record cannot be uploaded directly in place of this event. The record's uploadState upload queue is not implemented in this round.

The UI calls through the existing platform abstraction; Web/mobile reuse their own adapter capabilities and do not access the desktop bridge directly or create a new Host/runtime; the desktop continuous and mobile replayable message flows are unchanged. Layout, interaction, theme, i18n and Windows/macOS/Linux configuration behavior stay as-is.

## Implementation order and acceptance

Write the following scenario tests first, then wire in the events, and finally do runtime request verification:

1. All 12 occupation mappings complete; office/coding map to work/code; a skipped single-choice page sends the string null; other occupations map to other.
2. The three work-mode toggles each support check/uncheck; recommendation is null in code mode; options hidden after a mode switch do not leak old values.
3. Both start and third-page skip keep the click-time snapshot; skip does not trigger migration, and checking migration does not mean migration succeeded.
4. First automatic display and settings/shortcut opens each produce an exposure; skipping the first two pages, going back and repeated renders produce no end event or duplicate exposure; a failed save reports no end and a successful retry reports once; repeated clicks do not duplicate reports; an explicit reopen produces a new exposure.
5. Collapsing with X / Esc / the onboarding shortcut on each of the three pages reports close only once, with the correct exit_step; shown selections are kept, unshown fields are empty, and invalidated preferences do not leak after going back or changing mode; no settings/record writes, no migration triggered, no completion marked. Closing the app or uninstalling must not fabricate a close; reporting failure must not block exit.
6. Verify in real common request bodies that both events contain user_id and device_mid; logged-in accounts are correct and anonymous keeps an empty user_id; both events on the same device have a consistent device_mid that is stable across restarts. Mask real identities when showing logs or packet captures.
7. Run pnpm typecheck, pnpm lint and the related unit tests; verify desktop work/code, light/dark themes and the mobile adapter are unaffected. Cross-platform or runtime verification that cannot be completed must be explicitly recorded, not replaced by static reading.
8. In both Chinese and English, the end events' event_text for start / skip / close is non-empty and equals the actual button copy or close label at operation time (退出引导 / Exit onboarding); exit_action does not change with language. Switching language during async save must not change the already-captured event_text.

## Landing points and regression cases

`OccupationOnboarding` remains the sole owner of selection state; `useOnboardingTelemetry` only records actually-shown steps, the current mode and same-session end dedup in a layout effect, persisting no second copy of answers. The save entry freezes the snapshot first and sends end after settings succeed; close sends directly. Steps reset after the end, so a reopen does not inherit the last shown range.

| Case | Setup and action | Assertion | Automation location |
| ------- | ----------------------------------------- | ---------------------------------------------------------- | ---------------------------------------- |
| ONBT-01 | first auto/manual open, StrictMode, page switching, reopen | one exposure per actual open, no exposure when not shown | UI occupationOnboardingTelemetry.test.ts |
| ONBT-02 | start/skip after three-step selection, retry after save failure | one end after success, answers and language at click time preserved, migration intent does not equal success | same as above |
| ONBT-03 | close on any page, go back, change mode, close again | close and page number correct, unshown/invalidated preferences empty, nothing saved | same as above |
| ONBT-04 | common Core reporting anonymous/logged-in events | top-level user_id/device_mid, device identifier consistent after Core rebuild | services telemetryService.test.ts |
| ONBT-05 | reopen real desktop onboarding, close/start/skip | actual request bodies and receiver-side events, identity and fields complete | manual user verification |

Per the user's request, this round does not use E2E as an acceptance item; code is verified with component interaction tests and common Core request-body tests; the real client and production receiver are verified manually by the user and are not yet accepted. Web/mobile keep reusing the original platform adapter capabilities; no separate upload outlet was added.
