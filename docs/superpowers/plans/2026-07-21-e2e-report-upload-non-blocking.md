# E2E Report Upload Non-Blocking Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the `SPARK_E2E_REPORT_UPLOAD_REQUIRED` hard gate so a report platform upload failure only warns, while keeping the E2E and summary validation failure semantics.

**Architecture:** The macOS Bash and Windows PowerShell jobs keep saving the test status and attempting the upload first in the main `script`, ensuring failure scenarios still have diagnostic material. The final exit code only reads the E2E/summary validation result, no longer the report platform upload status; a CI config static test locks in consistent behavior on both platforms.

**Tech Stack:** GitLab CI YAML、Bash、PowerShell、Vitest、TypeScript

## Global Constraints

- Only change CI orchestration, the CI static test and the existing report upload spec; do not change product runtime code.
- A missing report platform token, network failure, `4xx/5xx` or timeout must not fail the CI job.
- E2E or summary validation failure must still fail, and the upload attempt must happen before returning the E2E exit code.
- The macOS and Windows jobs keep the same semantics.

---

### Task 1: Lock the non-blocking upload contract

**Files:**
- Modify: `packages/desktop/test/gitlabCiBuildGraph.test.ts:149`
- Test: `packages/desktop/test/gitlabCiBuildGraph.test.ts`

**Interfaces:**
- Consumes: the text of the two conversation-session E2E jobs in `.gitlab/ci/20-test.yml`.
- Produces: a static contract that keeps the upload location and failure video config and forbids `SPARK_E2E_REPORT_UPLOAD_REQUIRED`.

- [x] **Step 1: Write the failing test**

Rename the case to `collects failure videos without making report upload a CI gate`, and add for both jobs:

```ts
expect(macE2EJob).not.toContain("SPARK_E2E_REPORT_UPLOAD_REQUIRED");
expect(windowsE2EJob).not.toContain("SPARK_E2E_REPORT_UPLOAD_REQUIRED");
```

Keep the assertions that the uploader sits before the E2E exit, that there is no `after_script`, and that the failure video switch exists.

- [x] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run packages/desktop/test/gitlabCiBuildGraph.test.ts -t "collects failure videos"`

Expected: FAIL, pointing out that both jobs still contain `SPARK_E2E_REPORT_UPLOAD_REQUIRED`.

### Task 2: Remove the forced upload gate on both platforms

**Files:**
- Modify: `.gitlab/ci/20-test.yml:189`
- Test: `packages/desktop/test/gitlabCiBuildGraph.test.ts`

**Interfaces:**
- Consumes: Task 1's static contract.
- Produces: the report upload status is only used for a warning, and the job's final status is decided only by `$e2e_status` / `$e2eStatus`.

- [x] **Step 1: Write minimal implementation**

Delete from both jobs' variables:

```yaml
SPARK_E2E_REPORT_UPLOAD_REQUIRED: "1"
```

And delete from macOS:

```bash
if [[ "${SPARK_E2E_REPORT_UPLOAD_REQUIRED:-}" == "1" && "$report_upload_status" -ne 0 ]]; then
  exit "$report_upload_status"
fi
```

Delete from Windows:

```powershell
if ($env:SPARK_E2E_REPORT_UPLOAD_REQUIRED -eq "1" -and $reportUploadStatus -ne 0) {
  exit $reportUploadStatus
}
```

Keep the Chinese reason comment in both jobs: the external report platform belongs to the diagnostics chain, and its status must not override the test and summary validation results.

- [x] **Step 2: Run focused tests to verify they pass**

Run: `pnpm exec vitest run packages/desktop/test/gitlabCiBuildGraph.test.ts -t "collects failure videos"`

Run: `pnpm exec vitest run packages/desktop/test/ciPushE2eReportToFeedback.test.ts`

Expected: PASS。

- [ ] **Step 3: Verify repository gates**

Run: `pnpm --filter @spark/desktop typecheck:e2e`

Run: `pnpm typecheck`

Run: `pnpm lint`

Expected: all commands exit with code 0.

- [ ] **Step 4: Commit**

```bash
git add .gitlab/ci/20-test.yml packages/desktop/test/gitlabCiBuildGraph.test.ts docs/superpowers/plans/2026-07-21-e2e-report-upload-non-blocking.md
git commit -m "fix(ci): make e2e report upload non-blocking"
```
