# 13: Model Provider Read-Only Category and Failure Retry

Status: done

**Parent:** [Data sync: push local config to remote devices](../../remote/data-sync.md)

**What to build:** Add a read-only 「模型提供商」 category and overview row to the data sync dialog.

- The category lists the providers in the local Personal Layer (name, endpoint, models), with API Keys shown masked.
- Automatic delivery depends on a lane. The lane exists only while the local machine has a project open on that device.
- When the device has a lane, the category top shows the time and result of the latest automatic delivery. When the latest one failed, it shows the failure reason and 「重试」; clicking it re-runs one automatic delivery without waiting for the next automatic trigger.
- When the device has no lane, the category top shows 「打开该设备上的项目后自动同步」, with no retry offered.
- This category cannot be checked and does not join 「推送全部」. Model config stays local-authoritative, delivered automatically as a whole package (R3 route A).

**Blocked by:** [04: Tracer: data sync page and skill push](04-data-sync-page-skill-push.md)

```text
Renderer category page ──read──▶ local Host ──▶ Main Provisioning coordinator
                                         (keeps the latest result in memory per lane)
        │                                 ├─ has lane: return the latest result
        │                                 └─ no lane: return 「无 lane」
        └── [retry] (only with lane and failure) ──▶ local Host ──▶ coordinator: same single-flight lane, trailing sync
```

## Acceptance criteria

- [x] Main's Provisioning coordinator keeps the latest execution result in memory per lane (Environment key) (time, status, Secret-free failure reason), queryable by sourceServerId and provided to the Renderer through the local Host. When the device has no lane it returns 「无 lane」. No new persistence; results only flow on the local machine, never entering the remote workspace RPC contract or the phone allowlist.
- [x] When the device has no lane, the category top shows 「打开该设备上的项目后自动同步」, with no result and no 「重试」 shown. No delivery path is added for the no-project case, and no lane is registered for source-settings connections.
- [x] 「重试」 appears only when the device has a lane and the latest run failed, reusing the coordinator's existing single-flight lane and generation trailing sync, with no second sync path, no automatic retry and no timeout release.
- [x] The list is read-only and cannot be checked. The data sync page never shows API Keys in plaintext: the frontend masks them, with no new Host-side masked view.
- [x] The top description copy is 「模型配置以本机为准，保存后自动同步到远端；API Key 和登录态随配置同步」.
- [x] This row's checkbox in the overview is disabled; when the latest run failed, the 「差异」 column shows 「同步失败」, otherwise 「自动同步」; 「推送全部」 does not include this category.
- [x] Revised the R3 main spec §8.3 (the user-triggerable retry on failure is the only exception to "no user-triggered sync entry") and the Provider Provisioning spec (including its "no new Environment error state or settings page entry" description).
- [x] Chinese and English copy are complete.
- [x] Tests added before code changes.

## Verification

- Coordinator unit tests: the latest result is recorded per lane and queryable by sourceServerId; no lane returns 「无 lane」; a retry concurrent with an automatic trigger only takes the same lane and produces one trailing sync.
- Seam ②: display of the four states success, failure, in progress and no lane; the retry button only appears with a lane and a failure; Key masking; the overview row is not checkable.
- Seam ③ (local Docker remote runner): first open a project on that device, then use docker exec to make the container's Provider config target directory read-only and save the local model config once, forcing a delivery failure; after restoring writability, click 「重试」 in the category and assert the container config is updated and the status turns to success.
