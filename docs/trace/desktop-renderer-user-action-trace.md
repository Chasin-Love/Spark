# Desktop Renderer User Action Trace

## Status

- This document is the implementation spec for the Electron Desktop Renderer user semantic action trace.
- Only the `ui_action` Span is added; Web, phone, Host, CLI, RPC, and Spark Protocol do not integrate.
- `/event/report` keeps its existing events, fields, and counts, and does not reuse this Catalog.

## Architecture

```text
用户操作
  -> Renderer Feature Catalog
  -> Renderer 创建/结束 ui_action
  -> Renderer 有界批处理
  -> Main 透明 Broker
  -> OTLP
```

Main only distributes the rollout config, validates batches, and exports with its own credentials. Main does not create, end, resample,
rewrite, or re-attach Spans; Host/CLI receive no Trace Context.

## Catalog

### Core: 25 leaf features

| feature_id                         | action                                                                                                              |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `workspace.local.lifecycle`        | `open` / `switch` / `close`                                                                                         |
| `workspace.remote.lifecycle`       | `open_dialog` / `connect` / `reconnect` / `disconnect`                                                              |
| `workspace.project_binding`        | `attach` / `detach` / `work_outside_project`                                                                        |
| `task.lifecycle`                   | `create` / `open` / `archive` / `rename` / `delete`                                                                 |
| `task.layout`                      | `open_split` / `split_right` / `split_down` / `close_pane`                                                          |
| `conversation.composer.message`    | `send` / `stop`                                                                                                     |
| `conversation.composer.attachment` | `add` / `remove` / `retry_upload`                                                                                   |
| `conversation.composer.config`     | `change_model` / `change_thought_level` / `change_mode`                                                             |
| `conversation.queue.item`          | `send_now` / `edit` / `remove` / `reorder`                                                                          |
| `conversation.queue.policy`        | `resume` / `toggle_auto_drain` / `toggle_followup` / `clear_and_send` / `keep_and_send`                             |
| `conversation.history.branch`      | `retry` / `edit` / `fork` / `rewind_files`                                                                          |
| `conversation.history.feedback`    | `like` / `dislike` / `clear_feedback` / `copy`                                                                      |
| `conversation.blocking.user_input` | `select_option` / `submit_text` / `cancel`                                                                          |
| `conversation.blocking.hook`       | `review` / `dismiss`                                                                                                |
| `conversation.navigation`          | `load_older` / `jump_bottom` / `open_turn`                                                                          |
| `conversation.subagent`            | `expand` / `open_side_pane` / `open_split`                                                                          |
| `conversation.background_work`     | `open` / `cancel`                                                                                                   |
| `workbench.file`                   | `open_tree` / `refresh` / `open_file` / `open_preview`                                                              |
| `workbench.terminal`               | `open` / `close`                                                                                                    |
| `workbench.browser`                | `open` / `navigate` / `back` / `forward` / `refresh` / `open_external`                                              |
| `workbench.git`                    | `open` / `commit` / `generate_commit_message` / `run_action`                                                        |
| `extension.plugin`                 | `open_store` / `search` / `open_detail` / `install` / `enable` / `disable` / `update` / `uninstall` / `save_config` |
| `extension.mcp`                    | `authorize` / `refresh` / `enable` / `disable`                                                                      |
| `automation.lifecycle`             | `create` / `update` / `run_now` / `enable` / `disable` / `pause` / `resume` / `delete`                              |

### Settings: 17 leaf features

| feature_id               | action                                                                                                                                                                                                              |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `settings.navigation`    | `open_section` / `back_to_workspace` / `open_onboarding`                                                                                                                                                            |
| `settings.locale`        | `change_locale`                                                                                                                                                                                                     |
| `settings.appearance`    | `change_theme` / `change_ui_font_size` / `change_code_light_theme` / `change_code_dark_theme` / `toggle_code_line_numbers` / `toggle_code_line_wrap` / `change_code_font_size`                                      |
| `settings.terminal`      | `toggle_system_profile` / `save_font_family` / `change_shell`                                                                                                                                                       |
| `settings.search`        | `toggle_native_search`                                                                                                                                                                                              |
| `settings.network`       | `save_http_proxy` / `save_no_proxy` / `save_ca_certificate`                                                                                                                                                         |
| `settings.desktop`       | `toggle_hardware_acceleration` / `toggle_close_to_tray` / `toggle_keep_awake`                                                                                                                                       |
| `settings.update`        | `toggle_preview_updates` / `toggle_auto_update`                                                                                                                                                                     |
| `settings.notification`  | `toggle_notification` / `toggle_notification_sound`                                                                                                                                                                 |
| `settings.conversation`  | `change_interaction_behavior` / `toggle_ask_user_auto_resolution` / `toggle_model_io_retention` / `toggle_show_reasoning` / `toggle_show_todos` / `toggle_total_tokens_reminder` / `toggle_agent_always_background` |
| `settings.tool_grouping` | `toggle_explore_grouping` / `toggle_terminal_grouping` / `toggle_changes_grouping`                                                                                                                                  |
| `settings.task`          | `toggle_auto_archive` / `change_auto_archive_days`                                                                                                                                                                  |
| `settings.storage`       | `change_data_directory`                                                                                                                                                                                             |
| `settings.memory`        | `toggle_memory` / `refresh_memory` / `change_memory_scope`                                                                                                                                                          |
| `settings.browser`       | `toggle_browser_use` / `import_browser_data` / `toggle_insecure_certificates` / `clear_cache` / `clear_all_data`                                                                                                    |

`toggle_*` expresses the target value via `state_after=enabled|disabled`; `change_*` only allows low-cardinality enums;
`save_*` starts only on explicit submit. `toggle_memory` does not delete existing Memories.

## Lifecycle and fields

An action starts once it passes local validation and is about to produce a real semantic side effect. Navigation ends after the target view commits, a setting ends after the corresponding
preference or service write succeeds, and a Command completes only after the Renderer receives the `accepted` ACK. Confirmation-type actions
start from the final confirmation; a timeout or unload is `abandoned`. Telemetry failures must not change business outcomes.

Fixed outcomes: `completed` / `failed` / `rejected` / `cancelled` / `noop` / `abandoned`.

Fixed result sources: `local_commit` / `shared_settings` / `setting_service` /
`platform_result` / `authority_ack` / `optimistic_projection`。

The Span Name is fixed as `ui_action` and service.name is fixed as `zcode-desktop-renderer`. Allowed fields are only
the Catalog identifier, surface/trigger, result, controlled state, workspace/remote type, and action_id. Forbidden: prompt,
replies, file content, paths, workspaceIdentity, remoteSessionId, proxy addresses, certificate paths, font names,
Cookies, browsing history, Model I/O, full errors, and stacks.

## Rollout, batching, and failure contract

`/api/v1/client/configs` delivers `data.configs.rendererActionTrace`:

```json
{
  "enabled": true,
  "sampleRatio": 0.05,
  "enabledGroups": ["core", "settings"],
  "configVersion": "2026-08-25-v1"
}
```

- Off by default in production; missing config, first timeout, parse failure, or invalid config all mean no collection.
- Production sampleRatio only allows 0-0.20; development/automated tests explicitly use 1.0.
- Unknown groups are ignored; config updates only affect new Spans.
- Renderer queue 256; batch 32 entries / 256 KiB; fires on 2 seconds or a full batch.
- Main ingress 32 batches; OTLP timeout 3 seconds, retried at most once.
- A full queue, invalid DTO, or export failure only drops telemetry and never back-pressures the business.

## Acceptance

- Catalog features/actions are unique and complete.
- Zero change to `/event/report` calls and payloads.
- Zero changes to Host/CLI/RPC/Protocol.
- Web/phone never initialize and never send batches.
- Main preserves the Renderer-generated traceId/spanId/time/Resource/Attributes.
- No sensitive fields, no new 50ms Long Task, Renderer Heap growth no more than 10 MB, batch IPC P95 under 5ms.
