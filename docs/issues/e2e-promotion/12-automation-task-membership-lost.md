# Scheduled Task Run Session Lost Its Automation Membership

Status: needs-triage

Recorded during the 2026-10-17 batch E2E promotion. This round only fixed E2E; business code is unchanged.

- Regression: [TSL38](../../../packages/desktop/test/e2e/conversation-session/automations/manual-review/pending/conversation-session-automation-run-unread-clear.test.ts). The real scheduler dispatches and the model request completes; the Provider Selection migration is correct.
- Runtime evidence: `packages/desktop/.e2e-artifacts/pending-promotion-repair-closeout-final-1-1-20261016-02001f1247/`. `automation_runs.session_id` maps to a real task with `dispatch_status=dispatched` and `error=null`; the task's `unread_at` has a value, but `cron_automation_id=null` and `meta_json` also lacks `cronAutomationId`.
- Impact: the run session cannot be found by automation membership; the unread itself is not missing. This failure cannot be explained as the model returning no data.
- Location boundary: [Host dispatch](../../../packages/desktop/src/host/index.ts) already passes automationId into `createTask`; the [task adapter](../../../packages/services/src/spark-agent/zcodeTaskServiceAdapter.ts) also backfills cronAutomationId at creation. Where it gets lost in later index sync still needs tracing; the exact overwriting statement is not confirmed.
- The E2E uses the session ID from the run ledger to keep verifying unread clicking, and keeps the strict assertion that the task membership equals automationId, instead of passing off a join result as a healthy membership field.

Acceptance: after the scheduled run completes and later index syncs finish, the task keeps cronAutomationId; the corresponding session is visible, and clicking clears unread in both the UI and the index.

Follow-up rerun on 2026-10-17, `pending-promotion-repair-verified-current-1-4-20261016-02001f1247`: after finding the task through `automation_runs.session_id`, the UI "任务" (Tasks) section still had no blue dot, so the click-to-clear step never ran. A database `unread_at` existing does not mean the UI projection is healthy; the exact reason for the missing blue dot is still to be located and cannot be directly attributed to the missing `cronAutomationId`.

## 2026-10-20 Rerun Evidence (staging 52cd1bc1d3)

`pending-resume-52cd-extra-a-902-pending-20261019` failed again at the UI blue dot. The read-only database record at failure time shows: the scheduler has dispatched, error is null, the run task is completed and unread_at has a value; cron_automation_id is still null and meta_json lacks that membership. The UI's task section shows "暂无任务" ("no tasks"). This confirms both the missing membership and the list projection anomaly, and the former alone still cannot prove the exact causation of the latter.
